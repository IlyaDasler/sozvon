const fs = require('node:fs')
const path = require('node:path')

const installPath = path.resolve(__dirname, '../native/capture/node_modules/node-gyp/lib/install.js')
const source = fs.readFileSync(installPath, 'utf8')
if (source.includes('node-gyp-tar8-compatible')) process.exit(0)

const blockPattern = /            await pipeline\(\r?\n              res\.body,[\s\S]*?\r?\n            \)\r?\n          } catch \(err\) \{/g
const blocks = [...source.matchAll(blockPattern)]
if (blocks.length !== 1) {
  throw new Error('Unsupported node-gyp install.js: expected one header stream extraction block')
}

const replacement = `            // node-gyp-tar8-compatible: tar 8 removed node-gyp's legacy stream extractor.
            // Spool the verified HTTPS response to a temporary file and use tar 8's
            // file-based extractor. Remove the archive before copying headers to cache.
            const headerTarballPath = path.join(tarExtractDir, 'node-headers.tar.gz')
            await pipeline(
              res.body,
              // content checksum
              new ShaSum((_, checksum) => {
                const filename = path.basename(release.tarballUrl).trim()
                contentShasums[filename] = checksum
                log.verbose('content checksum', filename, checksum)
              }),
              createWriteStream(headerTarballPath)
            )
            await tar.extract({
              file: headerTarballPath,
              strip: 1,
              cwd: tarExtractDir,
              filter: isValid,
              onwarn
            })
            await fs.unlink(headerTarballPath)
          } catch (err) {`

const match = blocks[0]
fs.writeFileSync(installPath, source.slice(0, match.index) + replacement + source.slice(match.index + match[0].length), 'utf8')
