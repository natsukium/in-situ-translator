{ nixpkgs, system }:
let
  # The SDK is unfree; this instance keeps that acceptance out of the default shell.
  pkgs = import nixpkgs {
    inherit system;
    config = {
      allowUnfree = true;
      android_sdk.accept_license = true;
    };
  };
  abi =
    {
      aarch64-darwin = "arm64-v8a";
      x86_64-linux = "x86_64";
    }
    .${system};
  apiLevel = "35";
  sdk =
    (pkgs.androidenv.composeAndroidPackages {
      platformVersions = [ apiLevel ];
      includeEmulator = true;
      includeSystemImages = true;
      systemImageTypes = [ "google_apis" ];
      abiVersions = [ abi ];
    }).androidsdk;
  fenixVersion = "159.0.1";
  fenix = pkgs.fetchurl {
    url = "https://ftp.mozilla.org/pub/fenix/releases/${fenixVersion}/android/fenix-${fenixVersion}-android-${abi}/fenix-${fenixVersion}.multi.android-${abi}.apk";
    hash =
      {
        arm64-v8a = "sha256-5gflgcXm7W1puBktPjq2QEYQY1J3u33FwHhyiUiTdds=";
        x86_64 = "sha256-3EMQthk6XK3zt+/xGeZ3rqAGBxyEhPp6NYdMJhP9GOE=";
      }
      .${abi};
  };
in
{
  packages = [ sdk ];
  env = {
    ANDROID_HOME = "${sdk}/libexec/android-sdk";
    ANDROID_SDK_ROOT = "${sdk}/libexec/android-sdk";
    ANDROID_SYSTEM_IMAGE = "system-images;android-${apiLevel};google_apis;${abi}";
    FENIX_APK = "${fenix}";
    FENIX_VERSION = fenixVersion;
  };
}
