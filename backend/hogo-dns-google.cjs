// LOCAL DEVELOPMENT WORKAROUND ONLY — overrides Node's DNS resolvers to Google Public DNS
// for developer networks with broken local SRV/DNS resolution.
// NEVER use this file or preload it (-r ./hogo-dns-google.cjs) in any production start command,
// Dockerfile, package.json script, or render.yaml configuration.
require('node:dns').setServers(['8.8.8.8', '8.8.4.4']);
