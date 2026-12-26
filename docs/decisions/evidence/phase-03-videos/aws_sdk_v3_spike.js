const { S3Client, CreateBucketCommand, CreateMultipartUploadCommand, UploadPartCommand, CompleteMultipartUploadCommand, ListPartsCommand, GetObjectCommand, HeadObjectCommand, PutBucketCorsCommand, PutBucketLifecycleConfigurationCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const http = require('http');
const mk = (endpoint) => new S3Client({ region: 'us-east-1', endpoint, forcePathStyle: true, credentials: { accessKeyId: 'spikeadmin', secretAccessKey: 'spikeadmin123' } });
const internal = mk('http://spike-silo:9000');
const publicC = mk('http://localhost:19000');
const res = (k, v) => console.log(k.padEnd(60), JSON.stringify(v));
function req(method, url, headers = {}, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    // connect to the internal host, keep the signed Host header from the URL
    const r = http.request({ host: 'spike-silo', port: 9000, path: u.pathname + u.search, method, headers: { Host: u.host, ...headers } }, (rs) => {
      const chunks = []; rs.on('data', (c) => chunks.push(c)); rs.on('end', () => resolve({ status: rs.statusCode, headers: rs.headers, body: Buffer.concat(chunks) }));
    });
    r.on('error', reject); if (body) r.write(body); r.end();
  });
}
(async () => {
  try { await internal.send(new CreateBucketCommand({ Bucket: 'sdk' })); } catch (e) { if (!/BucketAlready/.test(e.name)) throw e; }
  await internal.send(new PutBucketCorsCommand({ Bucket: 'sdk', CORSConfiguration: { CORSRules: [{ AllowedOrigins: ['http://localhost:3001'], AllowedMethods: ['PUT', 'GET', 'HEAD'], AllowedHeaders: ['*'], ExposeHeaders: ['ETag'] }] } }));
  const { UploadId } = await internal.send(new CreateMultipartUploadCommand({ Bucket: 'sdk', Key: 'videos/x/source.mp4', ContentType: 'video/mp4' }));
  res('1 CreateMultipartUpload via INTERNAL endpoint', !!UploadId);
  const p1 = Buffer.alloc(5 * 1024 * 1024, 97), p2 = Buffer.from('tail-bytes');
  const etags = [];
  for (const [n, body] of [[1, p1], [2, p2]]) {
    const url = await getSignedUrl(publicC, new UploadPartCommand({ Bucket: 'sdk', Key: 'videos/x/source.mp4', UploadId, PartNumber: n }), { expiresIn: 300 });
    if (n === 1) res('2 presigned UploadPart URL host (signed with PUBLIC endpoint)', new URL(url).host);
    const r = await req('PUT', url, { Origin: 'http://localhost:3001', 'Content-Length': String(body.length) }, body);
    etags.push({ PartNumber: n, ETag: r.headers.etag });
    if (n === 1) res('3 PUT part via public-host URL -> status / ETag exposed (CORS)', { status: r.status, expose: r.headers['access-control-expose-headers'], acao: r.headers['access-control-allow-origin'] });
  }
  res('4 ListParts via internal endpoint', (await internal.send(new ListPartsCommand({ Bucket: 'sdk', Key: 'videos/x/source.mp4', UploadId }))).Parts.map((p) => [p.PartNumber, p.Size]));
  await internal.send(new CompleteMultipartUploadCommand({ Bucket: 'sdk', Key: 'videos/x/source.mp4', UploadId, MultipartUpload: { Parts: etags } }));
  res('5 HeadObject size', (await internal.send(new HeadObjectCommand({ Bucket: 'sdk', Key: 'videos/x/source.mp4' }))).ContentLength);
  const gurl = await getSignedUrl(publicC, new GetObjectCommand({ Bucket: 'sdk', Key: 'videos/x/source.mp4', ResponseContentDisposition: 'attachment; filename="video.mp4"', ResponseContentType: 'video/mp4' }), { expiresIn: 300 });
  const g = await req('GET', gurl, { Range: 'bytes=0-9' });
  res('6 presigned GET (public host) Range -> status / Content-Range / Disposition', { status: g.status, cr: g.headers['content-range'], cd: g.headers['content-disposition'] });
  let wrong = await req('GET', gurl.replace('localhost:19000', 'spike-silo:9000'), { Range: 'bytes=0-1' });
  res('7 same URL but Host changed -> status (expect 403)', wrong.status);
  const exp = await getSignedUrl(publicC, new GetObjectCommand({ Bucket: 'sdk', Key: 'videos/x/source.mp4' }), { expiresIn: 1 });
  await new Promise((r) => setTimeout(r, 2500));
  res('8 expired URL (1s) -> status', (await req('GET', exp, { Range: 'bytes=0-1' })).status);
  const big = await getSignedUrl(publicC, new GetObjectCommand({ Bucket: 'sdk', Key: 'k' }), { expiresIn: 604800 });
  res('9 expiresIn=7d accepted by signer', /X-Amz-Expires=604800/.test(big));
})().catch((e) => { console.error('ERRO', e.name, e.message); process.exit(1); });
