import sys, subprocess, struct, os, re, json, time
import boto3
from botocore.config import Config

OUT = "/out/test.mp4"

def sh(cmd):
    return subprocess.run(cmd, capture_output=True, text=True)

def atoms(path):
    res = []
    with open(path, "rb") as f:
        size = os.path.getsize(path)
        pos = 0
        while pos < size:
            f.seek(pos)
            hdr = f.read(8)
            if len(hdr) < 8:
                break
            sz, typ = struct.unpack(">I4s", hdr)
            if sz == 1:
                sz = struct.unpack(">Q", f.read(8))[0]
            if sz == 0:
                sz = size - pos
            res.append((typ.decode("latin1"), pos, sz))
            pos += sz
    return res

if not os.path.exists(OUT):
    r = sh(["ffmpeg", "-y", "-v", "error",
            "-f", "lavfi", "-i", "testsrc2=duration=60:size=1920x1080:rate=30,noise=alls=30:allf=t",
            "-f", "lavfi", "-i", "sine=frequency=440:duration=60",
            "-c:v", "libx264", "-preset", "ultrafast", "-b:v", "16M", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-shortest", OUT])
    print("gen rc", r.returncode, r.stderr[:200])

size = os.path.getsize(OUT)
print("arquivo:", size, "bytes (%.1f MB)" % (size / 1048576))
print("atoms (ordem):", [(t, s) for t, _, s in atoms(OUT)])

s3 = boto3.client("s3", endpoint_url="http://spike-silo:9000", aws_access_key_id="spikeadmin",
                  aws_secret_access_key="spikeadmin123", region_name="us-east-1",
                  config=Config(signature_version="s3v4", s3={"addressing_style": "path"}))
try:
    s3.create_bucket(Bucket="spike")
except Exception:
    pass
s3.upload_file(OUT, "spike", "videos/t/source.mp4")
url = s3.generate_presigned_url("get_object", Params={"Bucket": "spike", "Key": "videos/t/source.mp4"}, ExpiresIn=900)

def stats(stderr):
    m = re.findall(r"Statistics: (\d+) bytes read, (\d+) seeks", stderr)
    return m[-1] if m else None

t = time.time()
r = sh(["ffprobe", "-v", "error", "-print_format", "json", "-show_format", "-show_streams",
        "-rw_timeout", "30000000", url])
dt = time.time() - t
j = json.loads(r.stdout)
v = next(s for s in j["streams"] if s["codec_type"] == "video")
print("ffprobe via URL: %.2fs rc=%d" % (dt, r.returncode))
print("  duration:", j["format"]["duration"], "size:", j["format"]["size"], "bit_rate:", j["format"]["bit_rate"], "format:", j["format"]["format_name"])
print("  video:", v["codec_name"], v["width"], "x", v["height"], "avg_frame_rate", v["avg_frame_rate"], "r_frame_rate", v["r_frame_rate"])

r = sh(["ffprobe", "-v", "debug", "-show_entries", "format=duration", "-of", "csv=p=0", "-rw_timeout", "30000000", url])
s = stats(r.stderr)
print("ffprobe (debug) http statistics [bytes_read, seeks]:", s, "-> %.1f%% do arquivo" % (100 * int(s[0]) / size) if s else "")

dur = float(j["format"]["duration"])
ts = min(max(dur * 0.10, 1), max(dur - 0.5, 0))
t = time.time()
r = sh(["ffmpeg", "-y", "-v", "debug", "-rw_timeout", "30000000", "-ss", "%.3f" % ts, "-i", url,
        "-frames:v", "1", "-vf", "scale='min(1280,iw)':-2", "-q:v", "3", "/out/thumb.jpg"])
dt = time.time() - t
s = stats(r.stderr)
print("thumbnail @ %.1fs via URL: %.2fs rc=%d jpeg=%d bytes" % (ts, dt, r.returncode, os.path.getsize("/out/thumb.jpg") if os.path.exists("/out/thumb.jpg") else -1))
print("  http statistics [bytes_read, seeks]:", s, "-> %.1f%% do arquivo" % (100 * int(s[0]) / size) if s else "")
r = sh(["ffmpeg", "-version"])
print(r.stdout.splitlines()[0])
