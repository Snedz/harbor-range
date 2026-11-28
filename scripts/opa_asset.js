export function opaAsset(platform, arch) {
  return platform === 'linux' && arch === 'x64' ? 'opa_linux_amd64_static' : null;
}
