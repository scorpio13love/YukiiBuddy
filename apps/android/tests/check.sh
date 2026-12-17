#!/bin/sh
set -eu
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
keytool -genkeypair -keyalg RSA -alias test -keystore "$work/test.p12" -storepass fixture -storetype PKCS12 -validity 1 -dname CN=127.0.0.1 -ext SAN=IP:127.0.0.1
javac -d "$work" apps/android/src/dev/yukii/mobile/Endpoint.java apps/android/tests/EndpointTest.java
java -ea -Dsun.net.http.allowRestrictedHeaders=true -cp "$work" dev.yukii.mobile.EndpointTest "$work/test.p12"
