#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
gradle_log="$(mktemp)"
trap 'rm "$gradle_log"' EXIT

if ./gradlew "$@" 2>&1 | tee "$gradle_log"; then
    exit 0
else
    gradle_status=$?
fi

# Retry once only when Maven Central rate-limits a dependency download.
if ! grep -Eq "Could not (GET|HEAD) 'https://(repo\.maven\.apache\.org|repo1\.maven\.org)/maven2/[^']+'\. Received status code 429 " "$gradle_log"; then
    exit "$gradle_status"
fi

echo "Maven Central returned HTTP 429. Retrying Gradle once using the Google Cloud mirror."
./gradlew -Pcoucou.mavenCentralMirror=https://maven-central.storage-download.googleapis.com/maven2/ "$@"
