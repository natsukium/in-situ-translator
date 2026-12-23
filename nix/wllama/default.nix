# wllama built from source because the npm release cannot take the patches below, and the git tree
# ships no wasm. The output is a ready-to-import ESM package with its wasm.
{
  lib,
  stdenvNoCC,
  fetchFromGitHub,
  fetchurl,
  writeShellScriptBin,
  emscripten,
  cmake,
  gnumake,
  nodejs,
  python3,
  esbuild,
  typescript,
}:

let
  version = "4.0.0";
  llamaCommit = "0b51bb2";
  llamaBuildNumber = "12637";
  libllamaVersion = "b${llamaBuildNumber}-${llamaCommit}";

  dawnTag = "v20260317.182325";
  emdawnwebgpu = fetchurl {
    url = "https://github.com/google/dawn/releases/download/${dawnTag}/emdawnwebgpu_pkg-${dawnTag}.zip";
    hash = "sha256-jcrobGMNdrZ5SyccZXK+y6NvQjfRMr7hIaVmOMPXZXU=";
  };

  # CMake asks git for the llama.cpp version, which wllama checks against the JS side at load time.
  fakeGit = writeShellScriptBin "git" ''
    case "$*" in
      *rev-list*) echo ${llamaBuildNumber} ;;
      *rev-parse*) echo ${llamaCommit} ;;
      *) exit 1 ;;
    esac
  '';
in
stdenvNoCC.mkDerivation {
  pname = "wllama";
  inherit version;

  src = fetchFromGitHub {
    owner = "ngxson";
    repo = "wllama";
    tag = version;
    fetchSubmodules = true;
    hash = "sha256-Y0pPTFOq4DNwNIOjGz71plsMBketNHEYH/VHK71HXZo=";
  };

  patches = [
    ./0001-expose-load-params.patch
    ./0002-webgpu-bound-pending-writes.patch
  ];

  # WebKit has no wasm relaxed SIMD and refuses the whole module when one kernel file uses it.
  # The kernels it speeds up are CPU ones; the engine runs on WebGPU, where it makes no difference.
  postPatch = ''
    substituteInPlace CMakeLists.txt \
      --replace-fail "PROPERTIES COMPILE_OPTIONS -mrelaxed-simd)" "PROPERTIES COMPILE_OPTIONS -msimd128)"
  '';

  nativeBuildInputs = [
    fakeGit
    emscripten
    cmake
    gnumake
    nodejs
    python3
    esbuild
    typescript
  ];

  dontUseCmakeConfigure = true;

  buildPhase = ''
    runHook preBuild

    export HOME=$TMPDIR
    export EM_CACHE=$TMPDIR/emcache
    python3 -c "import zipfile; zipfile.ZipFile('${emdawnwebgpu}').extractall('emdawn')"

    mkdir build
    (
      cd build
      emcmake cmake .. \
        -DEMSCRIPTEN_SYSTEM_PROCESSOR=wasm \
        -DLLAMA_WASM_MEM64=OFF \
        -DGGML_RPC=ON \
        -DGGML_WEBGPU=ON \
        -DGGML_WEBGPU_JSPI=ON \
        -DEMDAWNWEBGPU_DIR=$PWD/../emdawn/emdawnwebgpu_pkg \
        -DWLLAMA_TEST_BACKEND=OFF
      emmake make wllama -j$NIX_BUILD_CORES
    )
    node scripts/pack_wasm.js build/wllama.wasm wllama.wasm

    # scripts/build_worker.sh reads the version from the llama.cpp git checkout, which is absent here.
    node --input-type=module -e '
      import fs from "node:fs";
      const embed = (name, file) =>
        `export const ''${name} = ''${JSON.stringify(fs.readFileSync(file, "utf8"))};\n`;
      fs.writeFileSync("src/workers-code/generated.ts",
        "export const LIBLLAMA_VERSION = \"${libllamaVersion}\";\n" +
        embed("LLAMA_CPP_WORKER_CODE", "src/workers-code/llama-cpp.js") +
        embed("OPFS_UTILS_WORKER_CODE", "src/workers-code/opfs-utils.js") +
        embed("WEBGPU_POLL_PATCH_CODE", "src/patch/webgpu-poll.js") +
        embed("RPC_TRANSPORT_WORKER_CODE", "src/workers-code/rpc-transport.js"));
    '

    esbuild src/index.ts --bundle --format=esm --target=es2022 --outfile=dist/index.js
    # tsconfig.build.json uses options TypeScript 7 removed. --noCheck because TypeScript 7's stricter
    # lib types reject code upstream checks with an older compiler; only the declarations are wanted.
    tsc src/index.ts --declaration --emitDeclarationOnly --noCheck --outDir dist/types \
      --module esnext --moduleResolution bundler --target esnext --lib esnext,dom \
      --strict --skipLibCheck --verbatimModuleSyntax

    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall

    mkdir -p $out
    cp -r dist/index.js dist/types wllama.wasm LICENCE $out/
    cat > $out/package.json <<EOF
    {
      "name": "@wllama/wllama",
      "version": "${version}",
      "type": "module",
      "exports": {
        ".": { "types": "./types/index.d.ts", "default": "./index.js" },
        "./wllama.wasm": "./wllama.wasm"
      }
    }
    EOF

    runHook postInstall
  '';

  meta = {
    description = "WebAssembly binding for llama.cpp, with WebGPU";
    homepage = "https://github.com/ngxson/wllama";
    license = lib.licenses.mit;
  };
}
