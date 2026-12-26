set -e
cd /tmp
ffmpeg -y -v error -f lavfi -i testsrc2=duration=2:size=320x240:rate=25 -f lavfi -i sine=duration=2 -c:v libx264 -pix_fmt yuv420p -c:a aac -shortest a.mp4
ffmpeg -y -v error -f lavfi -i testsrc2=duration=2:size=320x240:rate=25 -f lavfi -i sine=duration=2 -c:v libx264 -pix_fmt yuv420p -c:a aac -shortest -f mov a.mov
ffmpeg -y -v error -f lavfi -i testsrc2=duration=2:size=320x240:rate=25 -c:v libx265 -pix_fmt yuv420p -tag:v hvc1 -f mov hevc.mov 2>/dev/null || echo "sem libx265"
for f in a.mp4 a.mov hevc.mov; do
  [ -f $f ] || continue
  echo "== $f"
  ffprobe -v error -print_format json -show_format -show_streams $f | python3 -c "import sys,json;d=json.load(sys.stdin);f=d['format'];print('format_name=',f['format_name'],'| major_brand=',f.get('tags',{}).get('major_brand'),'| streams=',[(s['codec_type'],s['codec_name']) for s in d['streams']])" 2>/dev/null || ffprobe -v error -show_entries format=format_name:format_tags=major_brand -of default=nw=1 $f
done
