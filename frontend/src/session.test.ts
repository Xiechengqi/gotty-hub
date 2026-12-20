import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {restoreSession} from './session';

const fetchStub = vi.fn();
const account = {id:'u', csrf:'csrf', boot_id:'second'};
const response = (status:number, data:unknown) => new Response(JSON.stringify(data), {status});

beforeEach(()=>{
  vi.useFakeTimers();
  vi.stubGlobal('fetch', fetchStub);
});
afterEach(()=>{
  vi.useRealTimers();
  vi.unstubAllGlobals();
  fetchStub.mockReset();
});

it('retries outages without triggering login or creating a passwordless session', async()=>{
  fetchStub.mockRejectedValueOnce(new TypeError('offline'))
    .mockResolvedValueOnce(response(503,{error:'server_shutting_down'}))
    .mockResolvedValueOnce(new Response('<html>maintenance</html>'))
    .mockResolvedValueOnce(response(200,account));
  const restored=vi.fn(), login=vi.fn();
  restoreSession(restored,login);
  await vi.advanceTimersByTimeAsync(4000);
  expect(fetchStub.mock.calls.map(([url])=>url)).toEqual(Array(4).fill('/api/v1/me'));
  expect(restored).toHaveBeenCalledWith(account);
  expect(login).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it('rechecks the session if a passwordless login response was lost',async()=>{
  fetchStub.mockResolvedValueOnce(response(401,{error:'authentication_required'}))
    .mockRejectedValueOnce(new TypeError('disconnected'))
    .mockResolvedValueOnce(response(200,account));
  const restored=vi.fn(),login=vi.fn();
  restoreSession(restored,login);
  await vi.advanceTimersByTimeAsync(600);
  expect(fetchStub.mock.calls.map(([url])=>url)).toEqual(['/api/v1/me','/api/v1/auth/auto-login','/api/v1/me']);
  expect(restored).toHaveBeenCalledWith(account);
  expect(login).not.toHaveBeenCalled();
});

it('respects sign-out suppression',async()=>{
  fetchStub.mockResolvedValueOnce(response(401,{error:'authentication_required'}))
    .mockResolvedValueOnce(response(409,{error:'auto_login_suppressed'}));
  const login=vi.fn();
  restoreSession(vi.fn(),login);
  await vi.advanceTimersByTimeAsync(10);
  expect(login).toHaveBeenCalledWith(true);
  expect(vi.getTimerCount()).toBe(0);
});

it('cancels pending recovery when the account changes',async()=>{
  fetchStub.mockRejectedValueOnce(new TypeError('offline'));
  const restored=vi.fn(),login=vi.fn();
  const stop=restoreSession(restored,login);
  await vi.advanceTimersByTimeAsync(10);
  stop();
  await vi.advanceTimersByTimeAsync(5000);
  expect(fetchStub).toHaveBeenCalledTimes(1);
  expect(restored).not.toHaveBeenCalled();
  expect(login).not.toHaveBeenCalled();
});
