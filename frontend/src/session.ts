import {api, APIError, type Account} from './api';

async function currentAccount(signal:AbortSignal) {
  try {
    return await api<Account>('/me', undefined, undefined, signal);
  } catch (error) {
    // Only an authentication rejection should initiate passwordless login.
    if (signal.aborted || !(error instanceof APIError && error.status === 401)) throw error;
    return api<Account>('/auth/auto-login', {manual:false}, undefined, signal);
  }
}

// During exec the reverse proxy may drop connections or serve a maintenance
// page. Retry the session check until the Hub can answer for this browser.
export function restoreSession(onAccount:(value:Account)=>void, onLogin:(suppressed:boolean)=>void) {
  let cancelled = false;
  let request:AbortController;
  let timer:ReturnType<typeof setTimeout> | undefined;
  let delay = 500;
  async function check() {
    request = new AbortController();
    timer = setTimeout(() => request.abort(), 10000);
    let value:Account;
    try {
      value = await currentAccount(request.signal);
      if (!value?.id || !value.csrf) throw new Error('Invalid account response');
    } catch (error) {
      clearTimeout(timer);
      if (cancelled) return;
      if (error instanceof APIError && error.status < 500 && error.status !== 429 && error.status !== 408) {
        onLogin(error.code === 'auto_login_suppressed');
        return;
      }
      timer = setTimeout(check, delay);
      delay = Math.min(delay * 2, 5000);
      return;
    }
    clearTimeout(timer);
    if (!cancelled) onAccount(value);
  }
  void check();
  return () => {cancelled=true;request.abort();clearTimeout(timer);};
}
