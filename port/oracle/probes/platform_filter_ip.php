<?php
// Probe: PHP's filter_var IP flags, for next/src/server/laravel/ip.ts.
$ips = ['127.0.0.1','10.1.2.3','169.254.169.254','100.64.0.1','100.100.100.100','100.127.255.254','198.18.0.1','192.0.0.1','224.0.0.251','255.255.255.255','0.0.0.0','::1','::','fd12:3456::1','fe80::1','ff02::1','64:ff9b::a9fe:a9fe','64:ff9b:1::a9fe:a9fe','2002:a9fe:a9fe::1','2001:0:a9fe:a9fe::1','::ffff:169.254.169.254','0:0:0:0:0:ffff:7f00:1','::ffff:0:a9fe:a9fe','::a9fe:a9fe','8.8.8.8','93.184.215.14','2606:4700::1111','172.16.0.1','172.31.255.255','172.32.0.1','192.168.1.1','203.0.113.10','198.51.100.7','192.0.2.1','240.0.0.1','2001:db8::1','fec0::1','5f00::1','3ff3::1','2001:10::1','fc00::1','fbff::1','100::1','1.2.3','01.2.3.4','1.2.3.04','::ffff:1.2.3.4','not-an-ip','2604:a00::1','100.128.0.1', '192.88.99.1','fe7f::1','febf::1','fec0::1'];
$out = [];
foreach ($ips as $ip) {
    $out[$ip] = [
        'ip' => filter_var($ip, FILTER_VALIDATE_IP) !== false,
        'v4' => filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) !== false,
        'v6' => filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6) !== false,
        'nopriv' => filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE) !== false,
        'nores' => filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_RES_RANGE) !== false,
        'v4nopriv' => filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4 | FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) !== false,
        'v6nopriv' => filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6 | FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) !== false,
        'blocked' => Symfony\Component\HttpFoundation\IpUtils::checkIp($ip, Symfony\Component\HttpFoundation\IpUtils::PRIVATE_SUBNETS),
    ];
}
echo json_encode($out, JSON_PRETTY_PRINT);
