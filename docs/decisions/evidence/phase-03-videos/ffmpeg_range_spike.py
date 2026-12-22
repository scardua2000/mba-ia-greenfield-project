import subprocess, re, boto3, os
from botocore.config import Config
s3 = boto3.client("s3", endpoint_url="http://spike-silo:9000", aws_access_key_id="spikeadmin", aws_secret_access_key="spikeadmin123", region_name="us-east-1", config=Config(signature_version="s3v4", s3={"addressing_style": "path"}))
url = s3.generate_presigned_url("get_object", Params={"Bucket": "spike", "Key": "videos/t/source.mp4"}, ExpiresIn=900)
size = os.path.getsize("/out/test.mp4")
def run(label, ts, extra):
    r = subprocess.run(["ffmpeg","-y","-v","debug","-rw_timeout","30000000","-ss",str(ts),*extra,"-i",url,"-frames:v","1","-vf","scale='min(1280,iw)':-2","-q:v","3","/out/t.jpg"],capture_output=True,text=True)
    m = re.findall(r"Statistics: (\d+) bytes read, (\d+) seeks", r.stderr)[-1]
    print(f"{label:34s} t={ts:>5}s rc={r.returncode} lido={int(m[0])/1048576:6.1f}MB ({100*int(m[0])/size:4.1f}%) seeks={m[1]}")
for ts in (1, 6, 30, 55):
    run("accurate_seek (padrao)", ts, [])
for ts in (6, 30, 55):
    run("-noaccurate_seek", ts, ["-noaccurate_seek"])
# GOP real do arquivo
r = subprocess.run(["ffprobe","-v","error","-select_streams","v:0","-skip_frame","nokey","-show_entries","frame=pts_time","-of","csv=p=0","/out/test.mp4"],capture_output=True,text=True)
print("keyframes (s):", r.stdout.split()[:12])
