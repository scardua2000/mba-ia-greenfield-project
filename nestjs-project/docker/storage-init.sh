#!/bin/sh
# Creates the bucket and its CORS rule on the object storage server. Idempotent: it can run any number of times.
# Runs as the one-shot `storage-init` Compose service (see compose.yaml); `set -e` makes any failed command fail the service.
set -e

mcli alias set local "$STORAGE_ENDPOINT" "$STORAGE_ACCESS_KEY" "$STORAGE_SECRET_KEY"
mcli mb --ignore-existing local/"$STORAGE_BUCKET"

mcli cors set local/"$STORAGE_BUCKET" - <<XML
<CORSConfiguration>
  <CORSRule>
    <AllowedOrigin>${STORAGE_CORS_ORIGIN}</AllowedOrigin>
    <AllowedMethod>PUT</AllowedMethod>
    <AllowedMethod>GET</AllowedMethod>
    <AllowedMethod>HEAD</AllowedMethod>
    <AllowedHeader>*</AllowedHeader>
    <ExposeHeader>ETag</ExposeHeader>
  </CORSRule>
</CORSConfiguration>
XML

mcli cors get local/"$STORAGE_BUCKET"
