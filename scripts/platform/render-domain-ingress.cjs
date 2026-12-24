#!/usr/bin/env node
// Render separately from the live configuration; validate with nginx -t before installing.
const fs = require('node:fs');
const path = require('node:path');
const mode = process.argv[2];
if (!['prepare', 'secure-prepare', 'activate'].includes(mode)) {
  throw new Error('Usage: node scripts/platform/render-domain-ingress.cjs prepare|secure-prepare|activate');
}
const legacy = fs.readFileSync(path.join(__dirname, 'nginx.conf'), 'utf8');
const start = legacy.indexOf('server {\n    listen 443 ssl;');
if (start < 0) throw new Error('Legacy HTTPS template was not found');
const certificate = '/etc/nginx/ssl/eliangai.com/fullchain.pem';
const key = '/etc/nginx/ssl/eliangai.com/privkey.pem';
const acme = `    location ^~ /.well-known/acme-challenge/ {
        root /etc/nginx/ssl/acme-webroot;
        default_type text/plain;
        try_files $uri =404;
    }`;
// Public proof files are provisioned per host, outside Git. Never expose the TLS directory.
const proof = String.raw`    location ~ "^/(?:[a-f0-9]{32}\.txt|baidu_verify_[A-Za-z0-9_-]+\.html)$" {
        root /etc/nginx/ssl/acme-webroot/verification/$host;
        default_type text/plain;
        add_header X-Robots-Tag noindex always;
        add_header X-Content-Type-Options nosniff always;
        try_files $uri =404;
    }`;
const robots = String.raw`    location = /robots.txt {
        default_type text/plain;
        return 200 "User-agent: *\nAllow: /\nSitemap: https://eliangai.com/sitemap.xml\n";
    }`;
const sitemap = `    location = /sitemap.xml {
        default_type application/xml;
        return 200 '<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://eliangai.com/</loc></url>
  <url><loc>https://eliangai.com/privacy-policy</loc></url>
  <url><loc>https://eliangai.com/terms-of-service</loc></url>
</urlset>';
    }`;
const web = '    location / {';
const priorHttp = '    return 301 https://$host$request_uri;';
const split = legacy.indexOf(web, start);
if (split < 0 || !legacy.slice(0, start).includes(priorHttp)) {
  throw new Error('Check legacy HTTP redirect and HTTPS catch-all before migrating domains');
}
// Preserve the API proxy for existing sessions. All old page URLs go directly
// to the same path on the canonical host, including requests over plain HTTP.
const redirect = `${web}
        return 301 https://eliangai.com$request_uri;
    }`;
const migrated = legacy.slice(0, split)
  .replace(priorHttp, [acme, proof, redirect].join('\n'))
  .replace('add_header X-Accel-Buffering no always;', '$&\n        add_header X-Robots-Tag noindex always;')
  + [proof, robots, redirect, '}\n'].join('\n');
const https = legacy.slice(start)
  .replace('server_name scivisualizer.com www.scivisualizer.com;', 'server_name eliangai.com;')
  .replace('/etc/nginx/ssl/scivisualizer.com.crt', certificate)
  .replace('/etc/nginx/ssl/scivisualizer.com.key', key)
  .replace(web, [proof, robots, sitemap, web].join('\n'));
const http = `
server {
    listen 80;
    server_name eliangai.com www.eliangai.com;
${acme}
    location / {
        ${mode === 'activate' ? 'return 308 https://eliangai.com$request_uri;' : 'return 503;'}
    }
}
`;
const alias = `
server {
    listen 443 ssl;
    server_name www.eliangai.com;
    ssl_certificate ${certificate};
    ssl_certificate_key ${key};
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_ciphers HIGH:!aNULL:!MD5;
    return 308 https://eliangai.com$request_uri;
}
`;
const secureHold = `
server {
    listen 443 ssl;
    server_name eliangai.com www.eliangai.com;
    ssl_certificate ${certificate};
    ssl_certificate_key ${key};
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_ciphers HIGH:!aNULL:!MD5;
    add_header Retry-After 86400 always;
    return 503;
}
`;
const tls = mode === 'activate'
  ? '\n' + https + alias
  : mode === 'secure-prepare'
    ? secureHold
    : '';
process.stdout.write((mode === 'activate' ? migrated : legacy) + http + tls);
