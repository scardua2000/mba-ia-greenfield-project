import sys, time, urllib.request, urllib.error, json
import boto3
from botocore.config import Config
from botocore.exceptions import ClientError

name, port, ak, sk = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
EP = f"http://localhost:{port}"
ORIGIN = "http://localhost:3001"
res = {}

def client(ep):
    return boto3.client("s3", endpoint_url=ep, aws_access_key_id=ak, aws_secret_access_key=sk,
                        region_name="us-east-1", config=Config(signature_version="s3v4", s3={"addressing_style": "path"}))

def http(method, url, data=None, headers=None):
    req = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, r.headers, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.headers, e.read()

def step(k, fn):
    try:
        res[k] = fn()
    except ClientError as e:
        res[k] = f"ERRO {e.response['Error'].get('Code')}: {e.response['Error'].get('Message','')[:80]}"
    except Exception as e:
        res[k] = f"ERRO {type(e).__name__}: {str(e)[:100]}"

for _ in range(30):
    try:
        client(EP).list_buckets(); break
    except Exception:
        time.sleep(2)

s3 = client(EP)
B = "spike"
step("1 create_bucket", lambda: s3.create_bucket(Bucket=B)["ResponseMetadata"]["HTTPStatusCode"])
KEY = "videos/abc/source"
mp = {}
def create():
    mp["id"] = s3.create_multipart_upload(Bucket=B, Key=KEY, ContentType="video/mp4")["UploadId"]; return "ok"
step("2 create_multipart_upload", create)

part1 = b"a" * (5 * 1024 * 1024)
part2 = b"b" * 1234
etags = []

def put_part(n, body):
    url = s3.generate_presigned_url("upload_part", Params={"Bucket": B, "Key": KEY, "UploadId": mp["id"], "PartNumber": n}, ExpiresIn=600)
    st, h, _ = http("PUT", url, body, {"Origin": ORIGIN, "Content-Length": str(len(body))})
    etags.append({"PartNumber": n, "ETag": h.get("ETag") or h.get("Etag")})
    return {"status": st, "etag": h.get("ETag") or h.get("Etag"),
            "ACAO": h.get("Access-Control-Allow-Origin"), "ACEH": h.get("Access-Control-Expose-Headers")}
step("3 presigned UploadPart #1 (5MiB) com Origin", lambda: put_part(1, part1))
step("3 presigned UploadPart #2 (1KB) com Origin", lambda: put_part(2, part2))

def preflight():
    url = s3.generate_presigned_url("upload_part", Params={"Bucket": B, "Key": KEY, "UploadId": mp["id"], "PartNumber": 3}, ExpiresIn=600)
    st, h, _ = http("OPTIONS", url, None, {"Origin": ORIGIN, "Access-Control-Request-Method": "PUT", "Access-Control-Request-Headers": "content-type"})
    return {"status": st, "ACAO": h.get("Access-Control-Allow-Origin"), "ACAM": h.get("Access-Control-Allow-Methods"), "ACEH": h.get("Access-Control-Expose-Headers")}
step("4 CORS preflight OPTIONS (PUT)", preflight)

def list_parts():
    r = s3.list_parts(Bucket=B, Key=KEY, UploadId=mp["id"])
    return [(p["PartNumber"], p["Size"]) for p in r.get("Parts", [])]
step("5 list_parts (retomada)", list_parts)

def list_mpu():
    r = s3.list_multipart_uploads(Bucket=B)
    return len(r.get("Uploads", []))
step("6 list_multipart_uploads (em andamento)", list_mpu)

step("7 complete_multipart_upload", lambda: s3.complete_multipart_upload(Bucket=B, Key=KEY, UploadId=mp["id"], MultipartUpload={"Parts": etags})["ResponseMetadata"]["HTTPStatusCode"])
step("8 head_object (tamanho)", lambda: s3.head_object(Bucket=B, Key=KEY)["ContentLength"])
step("9 complete repetido (idempotencia)", lambda: s3.complete_multipart_upload(Bucket=B, Key=KEY, UploadId=mp["id"], MultipartUpload={"Parts": etags})["ResponseMetadata"]["HTTPStatusCode"])

def get_range():
    url = s3.generate_presigned_url("get_object", Params={"Bucket": B, "Key": KEY}, ExpiresIn=600)
    st, h, body = http("GET", url, None, {"Range": "bytes=5242880-5242889"})
    return {"status": st, "Content-Range": h.get("Content-Range"), "len": len(body), "Accept-Ranges": h.get("Accept-Ranges")}
step("10 presigned GET com Range", get_range)

def get_attach():
    url = s3.generate_presigned_url("get_object", Params={"Bucket": B, "Key": KEY, "ResponseContentDisposition": 'attachment; filename="video.mp4"', "ResponseContentType": "video/mp4"}, ExpiresIn=600)
    st, h, _ = http("GET", url, None, {"Range": "bytes=0-9"})
    return {"status": st, "Content-Disposition": h.get("Content-Disposition"), "Content-Type": h.get("Content-Type")}
step("11 presigned GET download (content-disposition)", get_attach)

def anon():
    st, _, _ = http("GET", f"{EP}/{B}/{KEY}")
    return st
step("12 GET anonimo no objeto (deve ser 403)", anon)

def host_mismatch():
    url = s3.generate_presigned_url("get_object", Params={"Bucket": B, "Key": KEY}, ExpiresIn=600)
    st, _, body = http("GET", url.replace("localhost", "127.0.0.1"), None, {"Range": "bytes=0-1"})
    return {"status": st, "erro": (b"SignatureDoesNotMatch" in body)}
step("13 URL assinada p/ host A usada em host B (deve falhar)", host_mismatch)

def public_signing():
    pub = client("http://public.example.test:9000")
    url = pub.generate_presigned_url("get_object", Params={"Bucket": B, "Key": KEY}, ExpiresIn=600)
    real = url.replace("public.example.test:9000", f"localhost:{port}")
    st, h, _ = http("GET", real, None, {"Range": "bytes=0-1", "Host": "public.example.test:9000"})
    return {"status": st}
step("14 assinar com host publico offline + Host header correto", public_signing)

def lifecycle():
    s3.put_bucket_lifecycle_configuration(Bucket=B, LifecycleConfiguration={"Rules": [{"ID": "abort-mpu", "Status": "Enabled", "Filter": {"Prefix": "videos/"}, "AbortIncompleteMultipartUpload": {"DaysAfterInitiation": 1}}]})
    return "aceito"
step("15 lifecycle AbortIncompleteMultipartUpload", lifecycle)

def abort_flow():
    u = s3.create_multipart_upload(Bucket=B, Key="videos/x/source")["UploadId"]
    s3.abort_multipart_upload(Bucket=B, Key="videos/x/source", UploadId=u)
    return len(s3.list_multipart_uploads(Bucket=B).get("Uploads", []))
step("16 abort_multipart_upload (uploads restantes)", abort_flow)

def cors_api():
    s3.put_bucket_cors(Bucket=B, CORSConfiguration={"CORSRules": [{"AllowedOrigins": [ORIGIN], "AllowedMethods": ["PUT", "GET", "HEAD"], "AllowedHeaders": ["*"], "ExposeHeaders": ["ETag"]}]})
    return "aceito"
step("17 put_bucket_cors", cors_api)

print("=====", name, EP)
for k in sorted(res, key=lambda x: int(x.split()[0])):
    print(f"{k}: {json.dumps(res[k], ensure_ascii=False)}")
