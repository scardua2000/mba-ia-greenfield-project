#!/bin/sh
# Bucket and CORS bootstrap with the mcli client shipped in pgsty/silo (default tag, not -distroless: needs sh).
# Verified 2026-12-21: runs twice with exit 0 (idempotent); `mcli cors get` returns the applied rule.
set -e
mcli alias set local http://localhost:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD"
mcli mb --ignore-existing local/videos
mcli cors set local/videos - <<'XML'
<CORSConfiguration>
  <CORSRule>
    <AllowedOrigin>http://localhost:3001</AllowedOrigin>
    <AllowedMethod>PUT</AllowedMethod>
    <AllowedMethod>GET</AllowedMethod>
    <AllowedMethod>HEAD</AllowedMethod>
    <AllowedHeader>*</AllowedHeader>
    <ExposeHeader>ETag</ExposeHeader>
  </CORSRule>
</CORSConfiguration>
XML
mcli cors get local/videos
