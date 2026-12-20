//! IP-based automatic login rules, ported from iVnc's fail-closed allowlist.
//!
//! Rules map a client IP network to the account it may enter without a
//! password. Matching uses insertion order so overlapping rules resolve
//! deterministically to the earliest entry. Sessions created this way carry
//! their client IP in sessions.bound_ip and are revoked as soon as the rules
//! no longer resolve that address to the same account.
use ipnet::IpNet;
use sqlx::Row;
use std::net::IpAddr;

pub fn normalize_ip(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V6(v6) => v6.to_ipv4_mapped().map(IpAddr::V4).unwrap_or(ip),
        _ => ip,
    }
}

/// Accepts plain addresses or CIDR notation and normalizes IPv4-mapped IPv6
/// networks so matching is independent of the socket family a peer used.
pub fn parse_network(value: &str) -> Option<IpNet> {
    let value = value.trim();
    if let Ok(ip) = value.parse::<IpAddr>() {
        return Some(IpNet::from(normalize_ip(ip)));
    }
    let net: IpNet = value.parse().ok()?;
    if let IpNet::V6(v6) = net {
        if let Some(v4) = v6.addr().to_ipv4_mapped() {
            if v6.prefix_len() >= 96 {
                return IpNet::new(IpAddr::V4(v4), v6.prefix_len() - 96)
                    .map(|n| n.trunc())
                    .ok();
            }
        }
    }
    Some(net.trunc())
}

/// Canonical storage form: bare addresses without a host prefix.
pub fn display_network(network: IpNet) -> String {
    let host = if network.addr().is_ipv4() { 32 } else { 128 };
    if network.prefix_len() == host {
        network.addr().to_string()
    } else {
        network.to_string()
    }
}

pub struct Rule {
    pub id: String,
    pub network: IpNet,
    pub username: String,
    pub created: i64,
}

pub async fn rules(db: &sqlx::SqlitePool) -> Result<Vec<Rule>, sqlx::Error> {
    let rows = sqlx::query("SELECT id,cidr,username,created FROM ip_rules ORDER BY rowid")
        .fetch_all(db)
        .await?;
    Ok(rows
        .into_iter()
        .filter_map(|row| {
            Some(Rule {
                id: row.get("id"),
                network: parse_network(row.get::<&str, _>("cidr"))?,
                username: row.get("username"),
                created: row.get("created"),
            })
        })
        .collect())
}

/// The first matching rule decides, so a later overlapping rule can never
/// silently rebind existing sessions to a different account.
pub fn match_user(rules: &[Rule], ip: IpAddr) -> Option<&str> {
    let ip = normalize_ip(ip);
    rules
        .iter()
        .find(|rule| rule.network.contains(&ip))
        .map(|rule| rule.username.as_str())
}

/// Every bound session must still resolve to the account holding it. Rules are
/// append-ordered, so deleting an entry can expose a later overlapping rule;
/// sessions owned by anyone else are revoked either way.
pub async fn revoke_unmatched(db: &sqlx::SqlitePool) -> Result<u64, sqlx::Error> {
    let rules = rules(db).await?;
    let rows = sqlx::query(
        "SELECT s.token,s.bound_ip,u.username FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.bound_ip IS NOT NULL",
    )
    .fetch_all(db)
    .await?;
    let mut stale = Vec::new();
    for row in rows {
        let valid = row
            .get::<&str, _>("bound_ip")
            .parse::<IpAddr>()
            .ok()
            .is_some_and(|ip| match_user(&rules, ip) == Some(row.get::<&str, _>("username")));
        if !valid {
            stale.push(row.get::<String, _>("token"));
        }
    }
    let mut removed = 0;
    for token in stale {
        removed += sqlx::query("DELETE FROM sessions WHERE token=?")
            .bind(token)
            .execute(db)
            .await?
            .rows_affected();
    }
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn networks_normalize_mapped_ipv4_and_host_bits() {
        assert_eq!(
            display_network(parse_network(" 192.168.1.19/24 ").unwrap()),
            "192.168.1.0/24"
        );
        assert_eq!(
            display_network(parse_network("::ffff:10.0.0.19/120").unwrap()),
            "10.0.0.0/24"
        );
        assert_eq!(
            display_network(parse_network("192.168.1.1").unwrap()),
            "192.168.1.1"
        );
        assert_eq!(
            display_network(parse_network("2001:db8::1").unwrap()),
            "2001:db8::1"
        );
        for invalid in [
            "",
            "localhost",
            "192.168.1.0/33",
            "192.168.1.*",
            "192.168.1.1:8088",
        ] {
            assert!(parse_network(invalid).is_none(), "{invalid}");
        }
    }

    #[test]
    fn first_inserted_rule_wins_overlaps() {
        let rules = vec![
            Rule {
                id: "a".into(),
                network: parse_network("10.0.0.0/24").unwrap(),
                username: "first".into(),
                created: 1,
            },
            Rule {
                id: "b".into(),
                network: parse_network("10.0.0.5").unwrap(),
                username: "second".into(),
                created: 2,
            },
        ];
        assert_eq!(
            match_user(&rules, "10.0.0.5".parse().unwrap()),
            Some("first")
        );
        assert_eq!(match_user(&rules, "10.0.1.5".parse().unwrap()), None);
        assert_eq!(
            match_user(&rules, "::ffff:10.0.0.9".parse().unwrap()),
            Some("first"),
            "matching must not depend on the peer socket family"
        );
    }
}
