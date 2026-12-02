// Run inside the existing backend and redirect stdout to a protected server-local
// .config/platform.env. Never print the result or copy existing identity stores.
const keys = [
  'OPENALEX_API_KEY', 'CROSSREF_EMAIL',
  'UNPAYWALL_EMAIL', 'TENCENTCLOUD_SECRET_ID', 'TENCENTCLOUD_SECRET_KEY',
  'TENCENT_SMS_SDK_APP_ID', 'TENCENT_SMS_SIGN_NAME', 'TENCENT_SMS_TEMPLATE_ID',
  'TENCENT_SMS_REGION',
];
const required = keys.filter(k => k.startsWith('TENCENT') && k !== 'TENCENT_SMS_REGION');
if (required.some(k => !process.env[k])) {
  console.error('Existing integration configuration is incomplete');
  process.exit(1);
}
const values = Object.fromEntries(keys.filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
Object.assign(values, {
  ELIANGMAT_ORIGINS: process.env.ELIANGMAT_ORIGINS || 'https://eliangai.com,https://www.eliangai.com,https://scivisualizer.com,https://www.scivisualizer.com',
  HOST:'0.0.0.0', PORT:'3000', ELIANGMAT_STORAGE_DIR:'/app/.data/platform',
});
for (const [key,value] of Object.entries(values)) process.stdout.write(key+'='+JSON.stringify(value)+'\n');
