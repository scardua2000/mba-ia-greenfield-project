import sys, urllib.request, urllib.error, boto3
from botocore.config import Config
port, ak, sk = sys.argv[1], sys.argv[2], sys.argv[3]
EP=f"http://localhost:{port}"; ORIGIN="http://localhost:3001"; B="spike"
s3=boto3.client("s3",endpoint_url=EP,aws_access_key_id=ak,aws_secret_access_key=sk,region_name="us-east-1",config=Config(signature_version="s3v4",s3={"addressing_style":"path"}))
s3.put_bucket_cors(Bucket=B,CORSConfiguration={"CORSRules":[{"AllowedOrigins":[ORIGIN],"AllowedMethods":["PUT","GET","HEAD"],"AllowedHeaders":["*"],"ExposeHeaders":["ETag"]}]})
print("get_bucket_cors:", s3.get_bucket_cors(Bucket=B)["CORSRules"])
u=s3.create_multipart_upload(Bucket=B,Key="videos/c/source")["UploadId"]
url=s3.generate_presigned_url("upload_part",Params={"Bucket":B,"Key":"videos/c/source","UploadId":u,"PartNumber":1},ExpiresIn=600)
def call(m,h,d=None):
    req=urllib.request.Request(url,data=d,method=m,headers=h)
    try:
        with urllib.request.urlopen(req,timeout=30) as r: return r.status,r.headers
    except urllib.error.HTTPError as e: return e.code,e.headers
st,h=call("OPTIONS",{"Origin":ORIGIN,"Access-Control-Request-Method":"PUT","Access-Control-Request-Headers":"content-type"})
print("preflight:",st,{k:h.get(k) for k in("Access-Control-Allow-Origin","Access-Control-Allow-Methods","Access-Control-Expose-Headers")})
st,h=call("PUT",{"Origin":ORIGIN,"Content-Length":"5"},b"hello")
print("PUT part:",st,{k:h.get(k) for k in("Access-Control-Allow-Origin","Access-Control-Expose-Headers","ETag")})
s3.abort_multipart_upload(Bucket=B,Key="videos/c/source",UploadId=u)
