const out = {};
for (const m of ['@nestjs/bullmq', 'bullmq', 'ioredis', '@aws-sdk/client-s3', '@aws-sdk/s3-request-presigner']) {
  try { const mod = require(m); out[m] = 'require OK (' + Object.keys(mod).length + ' exports) v' + require(m + '/package.json').version; }
  catch (e) { out[m] = 'require FALHOU: ' + e.code + ' ' + String(e.message).slice(0, 80); }
}
console.log(process.version, JSON.stringify(out, null, 1));
