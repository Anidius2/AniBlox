//! Network check: finds what on this PC can slow Roblox down — VPN adapters that Roblox's
//! traffic goes through, a system proxy, DPI tools — and measures how fast Roblox answers.
//! It only looks and measures; it changes nothing and never routes traffic itself.

use serde::Serialize;
use std::time::{Duration, Instant};

/// Roblox game servers live in 128.116.0.0/17; the route to this address is the route
/// the game's own traffic takes.
const ROBLOX_GAME_NET: [u8; 4] = [128, 116, 0, 1];

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NetReport {
    /// active VPN-like adapters (friendly names)
    pub vpns: Vec<String>,
    /// the VPN adapter Roblox's game traffic goes through, if any
    pub roblox_via: Option<String>,
    /// system proxy ("host:port" or a PAC address), if turned on
    pub proxy: Option<String>,
    /// running VPN / proxy / DPI programs (display names)
    pub tools: Vec<String>,
    /// how long the Roblox address lookup took, ms
    pub dns_ms: Option<u32>,
    /// how long a small request to Roblox took, ms (connection included)
    pub http_ms: Option<u32>,
}

/// Programs that tunnel or rewrite traffic. Exe name → name shown to the player.
const TOOLS: &[(&str, &str)] = &[
    ("goodbyedpi.exe", "GoodbyeDPI"),
    ("winws.exe", "zapret"),
    ("ciadpi.exe", "ByeDPI"),
    ("byedpi.exe", "ByeDPI"),
    ("v2rayN.exe", "v2rayN"),
    ("nekoray.exe", "Nekoray"),
    ("nekobox.exe", "NekoBox"),
    ("Hiddify.exe", "Hiddify"),
    ("clash-verge.exe", "Clash Verge"),
    ("Clash for Windows.exe", "Clash"),
    ("mihomo.exe", "Clash (mihomo)"),
    ("sing-box.exe", "sing-box"),
    ("xray.exe", "Xray"),
    ("Outline.exe", "Outline"),
    ("AmneziaVPN.exe", "AmneziaVPN"),
    ("openvpn.exe", "OpenVPN"),
    ("wireguard.exe", "WireGuard"),
    ("Psiphon3.exe", "Psiphon"),
    ("warp-svc.exe", "Cloudflare WARP"),
    ("ProtonVPN.exe", "Proton VPN"),
];

fn running_tools() -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for (exe, name) in TOOLS {
        if !crate::procs::pids_of(exe).is_empty() && !out.iter().any(|n| n == name) {
            out.push((*name).to_string());
        }
    }
    out
}

/// Words that mark an adapter as a tunnel, and ones that mark a harmless virtual adapter.
const VPN_WORDS: &[&str] = &[
    "vpn", "tap-", "tap ", "tun", "wintun", "wireguard", "openvpn", "outline", "amnezia", "hiddify",
    "sing-box", "nekoray", "clash", "mihomo", "v2ray", "xray", "warp", "zerotier", "hamachi", "radmin",
    "tailscale", "proton", "nordlynx", "psiphon", "softether",
];
const NOT_VPN: &[&str] = &["teredo", "isatap", "6to4", "ip-https", "npcap", "hyper-v", "vethernet", "vmware", "virtualbox", "wsl", "loopback", "bluetooth", "wi-fi direct", "kernel debug"];

fn looks_like_vpn(name: &str, desc: &str, if_type: u32) -> bool {
    let text = format!("{} {}", name, desc).to_lowercase();
    if NOT_VPN.iter().any(|w| text.contains(w)) {
        return false;
    }
    // 23 = PPP, 131 = tunnel; TAP and Wintun adapters report other types, so their names decide
    matches!(if_type, 23 | 131) || VPN_WORDS.iter().any(|w| text.contains(w))
}

#[cfg(windows)]
mod imp {
    use windows::Win32::Foundation::ERROR_BUFFER_OVERFLOW;
    use windows::Win32::NetworkManagement::IpHelper::{
        GetAdaptersAddresses, GetBestInterface, GAA_FLAG_INCLUDE_GATEWAYS, GAA_FLAG_SKIP_ANYCAST, GAA_FLAG_SKIP_DNS_SERVER,
        GAA_FLAG_SKIP_MULTICAST, IP_ADAPTER_ADDRESSES_LH,
    };
    use windows::Win32::NetworkManagement::Ndis::IfOperStatusUp;
    use windows::Win32::Networking::WinSock::{AF_INET, AF_UNSPEC, SOCKADDR_IN};

    pub struct Adapter {
        pub index: u32,
        pub name: String,
        pub desc: String,
        pub if_type: u32,
        /// its IPv4 addresses
        pub v4: Vec<[u8; 4]>,
        /// it has a default gateway (a router behind it)
        pub gateway: bool,
    }

    /// Adapters that are up.
    pub fn adapters() -> Vec<Adapter> {
        let flags = GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER | GAA_FLAG_INCLUDE_GATEWAYS;
        let mut size: u32 = 16 * 1024;
        for _ in 0..3 {
            let mut buf = vec![0u8; size as usize];
            let first = buf.as_mut_ptr() as *mut IP_ADAPTER_ADDRESSES_LH;
            let rc = unsafe { GetAdaptersAddresses(AF_UNSPEC.0 as u32, flags, None, Some(first), &mut size) };
            if rc == ERROR_BUFFER_OVERFLOW.0 {
                continue;
            }
            if rc != 0 {
                return Vec::new();
            }
            let mut out = Vec::new();
            let mut p = first as *const IP_ADAPTER_ADDRESSES_LH;
            while !p.is_null() {
                let a = unsafe { &*p };
                if a.OperStatus == IfOperStatusUp {
                    let mut v4 = Vec::new();
                    let mut u = a.FirstUnicastAddress;
                    while !u.is_null() {
                        let ua = unsafe { &*u };
                        let sa = ua.Address.lpSockaddr;
                        if !sa.is_null() && unsafe { (*sa).sa_family } == AF_INET {
                            let sin = unsafe { &*(sa as *const SOCKADDR_IN) };
                            v4.push(unsafe { sin.sin_addr.S_un.S_addr }.to_ne_bytes());
                        }
                        u = ua.Next;
                    }
                    out.push(Adapter {
                        index: unsafe { a.Anonymous1.Anonymous.IfIndex },
                        name: unsafe { a.FriendlyName.to_string() }.unwrap_or_default(),
                        desc: unsafe { a.Description.to_string() }.unwrap_or_default(),
                        if_type: a.IfType,
                        v4,
                        gateway: !a.FirstGatewayAddress.is_null(),
                    });
                }
                p = a.Next;
            }
            return out;
        }
        Vec::new()
    }

    /// Index of the adapter the system would send packets for this IPv4 address through.
    pub fn route_index(ip: [u8; 4]) -> Option<u32> {
        let mut idx = 0u32;
        let rc = unsafe { GetBestInterface(u32::from_ne_bytes(ip), &mut idx) };
        (rc == 0).then_some(idx)
    }

    /// System proxy from the Windows settings ("Proxy" page), if turned on.
    pub fn proxy() -> Option<String> {
        use winreg::enums::HKEY_CURRENT_USER;
        let k = winreg::RegKey::predef(HKEY_CURRENT_USER).open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings").ok()?;
        let on: u32 = k.get_value("ProxyEnable").unwrap_or(0);
        let server: String = k.get_value("ProxyServer").unwrap_or_default();
        if on == 1 && !server.trim().is_empty() {
            return Some(server.trim().to_string());
        }
        let pac: String = k.get_value("AutoConfigURL").unwrap_or_default();
        (!pac.trim().is_empty()).then(|| pac.trim().to_string())
    }
}

#[cfg(not(windows))]
mod imp {
    pub struct Adapter {
        pub index: u32,
        pub name: String,
        pub desc: String,
        pub if_type: u32,
        pub v4: Vec<[u8; 4]>,
        pub gateway: bool,
    }
    pub fn adapters() -> Vec<Adapter> {
        Vec::new()
    }
    pub fn route_index(_ip: [u8; 4]) -> Option<u32> {
        None
    }
    pub fn proxy() -> Option<String> {
        None
    }
}

/// One address of this PC in a home network that a phone could open.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HomeAddr {
    pub ip: String,
    /// the adapter's name as Windows shows it ("Ethernet", "Беспроводная сеть")
    pub adapter: String,
    /// "cable", "wifi" or "other"
    pub kind: String,
}

/// This PC's home-network addresses, the likeliest first. VPN and tunnel adapters are left out
/// (a phone can't reach the PC through them), and so are virtual ones without a router behind them
/// (Hyper-V, VirtualBox, WSL). Adapters with a router come first; cable before Wi-Fi.
pub fn home_addresses() -> Vec<HomeAddr> {
    let mut list: Vec<(u8, HomeAddr)> = Vec::new();
    for a in imp::adapters() {
        if looks_like_vpn(&a.name, &a.desc, a.if_type) || a.if_type == 24 {
            continue; // 24 = loopback
        }
        let text = format!("{} {}", a.name, a.desc).to_lowercase();
        let virt = ["hyper-v", "vethernet", "vmware", "virtualbox", "wsl", "npcap", "host-only"].iter().any(|w| text.contains(w));
        if virt && !a.gateway {
            continue;
        }
        let kind = match a.if_type {
            6 => "cable",
            71 => "wifi",
            _ => "other",
        };
        for ip in &a.v4 {
            let v = std::net::Ipv4Addr::from(*ip);
            if !v.is_private() {
                continue;
            }
            let rank = (if a.gateway { 0 } else { 4 }) + (if virt { 2 } else { 0 }) + (if kind == "other" { 1 } else { 0 });
            let item = HomeAddr { ip: v.to_string(), adapter: a.name.clone(), kind: kind.into() };
            if !list.iter().any(|(_, h)| h.ip == item.ip) {
                list.push((rank, item));
            }
        }
    }
    list.sort_by_key(|(r, h)| (*r, if h.kind == "cable" { 0 } else { 1 }));
    list.into_iter().map(|(_, h)| h).collect()
}

/// Adapters, route and proxy: instant, no network requests.
fn quick() -> NetReport {
    let adapters = imp::adapters();
    let vpn: Vec<&imp::Adapter> = adapters.iter().filter(|a| looks_like_vpn(&a.name, &a.desc, a.if_type)).collect();
    let roblox_via = imp::route_index(ROBLOX_GAME_NET).and_then(|i| vpn.iter().find(|a| a.index == i)).map(|a| a.name.clone());
    NetReport {
        vpns: vpn.iter().map(|a| a.name.clone()).collect(),
        roblox_via,
        proxy: imp::proxy(),
        tools: running_tools(),
        dns_ms: None,
        http_ms: None,
    }
}

/// The full check. `measure` adds the timing of a lookup and a small request to Roblox.
#[tauri::command]
pub async fn net_check(measure: bool) -> crate::util::Res<NetReport> {
    let mut r = tokio::task::spawn_blocking(quick).await.map_err(|e| e.to_string())?;
    if !measure {
        return Ok(r);
    }
    r.dns_ms = tokio::task::spawn_blocking(|| {
        use std::net::ToSocketAddrs;
        let t = Instant::now();
        ("clientsettingscdn.roblox.com", 443).to_socket_addrs().ok()?.next()?;
        Some(t.elapsed().as_millis() as u32)
    })
    .await
    .ok()
    .flatten();
    // a fresh connection each time, the way the game's first request goes; best of two
    let client = reqwest::Client::builder()
        .user_agent(concat!("AniBlox/", env!("CARGO_PKG_VERSION")))
        .pool_max_idle_per_host(0)
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|e| e.to_string())?;
    let mut best: Option<u32> = None;
    for _ in 0..2 {
        let t = Instant::now();
        if let Ok(resp) = client.get("https://clientsettingscdn.roblox.com/v2/client-version/WindowsPlayer").send().await {
            if resp.status().is_success() {
                let ms = t.elapsed().as_millis() as u32;
                best = Some(best.map_or(ms, |b| b.min(ms)));
            }
        }
    }
    r.http_ms = best;
    Ok(r)
}

/// Opens the Windows settings page where the player can fix what the check found.
#[tauri::command]
pub fn net_open_settings(page: String) -> crate::util::Res<()> {
    let uri = match page.as_str() {
        "proxy" => "ms-settings:network-proxy",
        "vpn" => "ms-settings:network-vpn",
        _ => "ms-settings:network-status",
    };
    std::process::Command::new("explorer").arg(uri).spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::looks_like_vpn;

    #[test]
    fn adapters() {
        assert!(looks_like_vpn("WireGuard Tunnel", "WireGuard Tunnel", 53));
        assert!(looks_like_vpn("Ethernet 3", "TAP-Windows Adapter V9", 6));
        assert!(looks_like_vpn("Outline-TAP0901", "TAP-Windows Adapter V9 for Outline", 6));
        assert!(looks_like_vpn("sing-box", "sing-box Tunnel", 53));
        assert!(!looks_like_vpn("Ethernet", "Realtek PCIe 2.5GbE Family Controller", 6));
        assert!(!looks_like_vpn("Wi-Fi", "Intel(R) Wi-Fi 6E AX211 160MHz", 71));
        assert!(!looks_like_vpn("vEthernet (WSL)", "Hyper-V Virtual Ethernet Adapter", 6));
        assert!(!looks_like_vpn("Teredo Tunneling Pseudo-Interface", "Teredo Tunneling Pseudo-Interface", 131));
    }
}
