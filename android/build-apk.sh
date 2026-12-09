#!/bin/bash
# the keystore and its password never go into this repository; export KS_PASS before building
: "${KS_PASS:?set KS_PASS first}"
set -e
BT=/downloads/android/android-13
AJ=$BT/android.jar
P=/downloads/android/proj
cd $P
rm -rf classes dexout gen compiled.zip base.apk aligned.apk classes.dex
mkdir -p classes dexout gen
# resources first, because the generated R class has to exist before the Java is compiled
$BT/aapt2 compile --dir res -o compiled.zip
$BT/aapt2 link -o base.apk -I $AJ --manifest AndroidManifest.xml -A assets compiled.zip --java gen --min-sdk-version 21 --target-sdk-version 33 --version-code 25 --version-name 1.0.0
java -Dfile.encoding=UTF-8 -jar /downloads/android/ecj.jar -encoding UTF-8 -source 8 -target 8 -nowarn -bootclasspath $AJ -d classes src/com/fares/systemquests/*.java gen/com/fares/systemquests/R.java
$BT/d8 --lib $AJ --min-api 21 --output dexout classes/com/fares/systemquests/*.class
cp dexout/classes.dex .
zip -q -X base.apk classes.dex
$BT/zipalign -f 4 base.apk aligned.apk
$BT/apksigner sign --ks keystore.jks --ks-pass pass:"$KS_PASS" --key-pass pass:"$KS_PASS" --out /downloads/system-quests.apk aligned.apk
echo "APK built"
