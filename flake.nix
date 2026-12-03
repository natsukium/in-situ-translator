{
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";

  outputs =
    { nixpkgs, ... }:
    let
      lib = nixpkgs.lib;
      forAllSystems = lib.genAttrs [
        "aarch64-darwin"
        "x86_64-linux"
        "aarch64-linux"
      ];
      # Systems with both an emulator build in nixpkgs and a Fenix APK for their ABI.
      androidSystems = [
        "aarch64-darwin"
        "x86_64-linux"
      ];
    in
    {
      packages = forAllSystems (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
        in
        {
          wllama = pkgs.callPackage ./nix/wllama { };
        }
      );

      devShells = forAllSystems (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          wllama = pkgs.callPackage ./nix/wllama { };
          shell = {
            packages = [
              pkgs.nodejs_26
              pkgs.pnpm
              pkgs.resvg
            ];
            # Browsers for `pnpm test:browser`. The npm `playwright` package is pinned to
            # pkgs.playwright-driver.version, since each release only runs its own builds.
            PLAYWRIGHT_BROWSERS_PATH = pkgs.playwright-driver.browsers;
            PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = "1";
            # For `pnpm test:e2e:firefox`, which drives Firefox over WebDriver because Playwright's
            # Firefox cannot load extensions. firefox-bin is unfree; the source build is not.
            GECKODRIVER = lib.getExe pkgs.geckodriver;
            FIREFOX =
              if pkgs.stdenv.hostPlatform.isDarwin then
                "${pkgs.firefox-unwrapped}/Applications/Firefox.app/Contents/MacOS/firefox"
              else
                lib.getExe pkgs.firefox-unwrapped;
            # package.json depends on "link:.wllama"; a plain symlink would let nix-collect-garbage
            # delete the package out from under node_modules.
            shellHook = ''
              nix-store --add-root .wllama --realise ${wllama} > /dev/null
            '';
          };
        in
        {
          default = pkgs.mkShell shell;
        }
        // lib.optionalAttrs (lib.elem system androidSystems) {
          # For `pnpm test:e2e:android`: the Android SDK and emulator, and Firefox for Android.
          # A separate shell because the SDK is large and unfree.
          android =
            let
              android = import ./nix/android.nix { inherit nixpkgs system; };
            in
            pkgs.mkShell (shell // android.env // { packages = shell.packages ++ android.packages; });
        }
      );
    };
}
