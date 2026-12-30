//! 친구에게 알려 줄 이 PC의 IPv4 주소 하나. `ipconfig`에서 이더넷 어댑터에 나오는 주소다.

use std::net::Ipv4Addr;

#[cfg_attr(not(any(windows, test)), allow(dead_code))]
struct Card {
    /// `이더넷`처럼 Windows에 보이는 이름과 장치 설명
    name: String,
    ethernet: bool,
    gateway: bool,
    metric: u32,
    ip: Ipv4Addr,
}

/// 가상 어댑터에 흔히 들어가는 말. WSL, 가상 머신, VPN의 주소로는 친구가 접속할 수 없다.
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
const VIRTUAL: [&str; 18] = [
    "virtual", "vethernet", "hyper-v", "vmware", "virtualbox", "wsl", "docker", "vpn", "tap-", "tunnel", "wintun", "wireguard", "tailscale",
    "zerotier", "loopback", "bluetooth", "fortinet", "anyconnect",
];

/// 실제 장치, 이더넷, 기본 게이트웨이가 있는 것, 우선순위가 높은 것의 순서로 고른다.
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
fn best(cards: Vec<Card>) -> Option<Ipv4Addr> {
    cards
        .into_iter()
        .filter(|c| !c.ip.is_loopback() && !c.ip.is_link_local() && !c.ip.is_unspecified())
        .min_by_key(|c| {
            let name = c.name.to_lowercase();
            (VIRTUAL.iter().any(|v| name.contains(v)), !c.ethernet, !c.gateway, c.metric)
        })
        .map(|c| c.ip)
}

/// 네트워크에 연결되어 있지 않으면 `None`
pub fn address() -> Option<String> {
    #[cfg(windows)]
    if let Some(ip) = best(cards()) {
        return Some(ip.to_string());
    }
    local_ip_address::local_ip().ok().filter(|ip| ip.is_ipv4()).map(|ip| ip.to_string())
}

/// 연결된 네트워크 어댑터의 IPv4 주소들
#[cfg(windows)]
fn cards() -> Vec<Card> {
    use windows_sys::Win32::{
        Foundation::{ERROR_BUFFER_OVERFLOW, ERROR_SUCCESS},
        NetworkManagement::{
            IpHelper::{GetAdaptersAddresses, GAA_FLAG_INCLUDE_GATEWAYS, IF_TYPE_ETHERNET_CSMACD, IP_ADAPTER_ADDRESSES_LH},
            Ndis::IfOperStatusUp,
        },
        Networking::WinSock::{AF_INET, SOCKADDR_IN},
    };
    /// # Safety
    /// `p`는 비어 있거나 0으로 끝나는 문자열을 가리켜야 한다.
    unsafe fn text(p: *const u16) -> String {
        if p.is_null() {
            return String::new();
        }
        let len = (0..).take_while(|&i| *p.add(i) != 0).count();
        String::from_utf16_lossy(std::slice::from_raw_parts(p, len))
    }
    let mut size = 16 * 1024u32;
    for _ in 0..4 {
        // u64로 잡아 구조체의 정렬을 맞춘다
        let mut buffer = vec![0u64; size as usize / 8 + 1];
        let first = buffer.as_mut_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
        // SAFETY: `first`는 `size`바이트를 쓸 수 있는 자리다
        match unsafe { GetAdaptersAddresses(AF_INET as u32, GAA_FLAG_INCLUDE_GATEWAYS, std::ptr::null(), first, &mut size) } {
            ERROR_SUCCESS => {}
            // 필요한 크기를 `size`에 적어 준다
            ERROR_BUFFER_OVERFLOW => continue,
            _ => return vec![],
        }
        let mut out = vec![];
        let mut at: *const IP_ADAPTER_ADDRESSES_LH = first;
        // SAFETY: 성공하면 목록은 모두 `buffer` 안을 가리키고 마지막은 비어 있다. `buffer`는 끝까지 살아 있다
        while let Some(a) = unsafe { at.as_ref() } {
            at = a.Next;
            if a.OperStatus != IfOperStatusUp {
                continue;
            }
            let name = unsafe { format!("{} {}", text(a.FriendlyName), text(a.Description)) };
            let mut ip = a.FirstUnicastAddress;
            while let Some(u) = unsafe { ip.as_ref() } {
                ip = u.Next;
                let Some(s) = (unsafe { u.Address.lpSockaddr.as_ref() }) else { continue };
                if s.sa_family != AF_INET {
                    continue;
                }
                let raw = unsafe { (*u.Address.lpSockaddr.cast::<SOCKADDR_IN>()).sin_addr.S_un.S_addr };
                out.push(Card {
                    name: name.clone(),
                    ethernet: a.IfType == IF_TYPE_ETHERNET_CSMACD,
                    gateway: !a.FirstGatewayAddress.is_null(),
                    metric: a.Ipv4Metric,
                    ip: Ipv4Addr::from(raw.to_ne_bytes()),
                });
            }
        }
        return out;
    }
    vec![]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn card(name: &str, ethernet: bool, gateway: bool, ip: [u8; 4]) -> Card {
        Card { name: name.into(), ethernet, gateway, metric: 25, ip: ip.into() }
    }

    #[test]
    fn 이더넷의_실제_주소를_고른다() {
        let wsl = || card("vEthernet (WSL) Hyper-V Virtual Ethernet Adapter", true, false, [172, 28, 0, 1]);
        let vbox = || card("이더넷 2 VirtualBox Host-Only Ethernet Adapter", true, false, [192, 168, 56, 1]);
        let vpn = || card("이더넷 3 TAP-Windows Adapter V9", true, true, [10, 8, 0, 2]);
        let wifi = || card("Wi-Fi Intel(R) Wi-Fi 6 AX201", false, true, [192, 168, 0, 20]);
        let lan = || card("이더넷 Realtek PCIe GbE Family Controller", true, true, [10, 20, 30, 40]);
        let off = || card("이더넷 Realtek PCIe GbE Family Controller", true, false, [169, 254, 1, 1]);
        assert_eq!(best(vec![wsl(), vbox(), vpn(), wifi(), lan()]), Some([10, 20, 30, 40].into()));
        // 게이트웨이가 없는 사내망이어도 이더넷이 먼저다
        assert_eq!(best(vec![wifi(), Card { gateway: false, ..lan() }]), Some([10, 20, 30, 40].into()));
        // 유선이 없으면 무선
        assert_eq!(best(vec![wsl(), off(), vpn(), wifi()]), Some([192, 168, 0, 20].into()));
        // 가상 스위치에 실제 주소가 붙은 PC
        assert_eq!(best(vec![wsl(), card("vEthernet (외부) Hyper-V Virtual Ethernet Adapter", true, true, [10, 1, 1, 1])]), Some([10, 1, 1, 1].into()));
        assert_eq!(best(vec![off()]), None);
    }
}
