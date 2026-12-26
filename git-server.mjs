// A made-up host for Git over https: `git http-backend` behind node, slow for acme/web.
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import https from 'node:https'

const [root, key, cert] = process.argv.slice(2)
const wait = (ms) => new Promise((done) => setTimeout(done, ms))
https
  .createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
    const url = new URL(req.url, 'https://git.acme.test')
    const slow = req.method === 'POST' && url.pathname.startsWith('/acme/web/')
    console.log(req.method, url.pathname, url.search)
    const git = spawn('git', ['http-backend'], {
      env: {
        PATH: process.env.PATH, GIT_PROJECT_ROOT: root, GIT_HTTP_EXPORT_ALL: '1', PATH_INFO: url.pathname, QUERY_STRING: url.search.slice(1),
        REQUEST_METHOD: req.method, CONTENT_TYPE: req.headers['content-type'] ?? '', HTTP_CONTENT_ENCODING: req.headers['content-encoding'] ?? '',
        GIT_PROTOCOL: req.headers['git-protocol'] ?? '', REMOTE_ADDR: '127.0.0.1', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'safe.directory', GIT_CONFIG_VALUE_0: '*',
      },
      stdio: ['pipe', 'pipe', 'inherit'],
    })
    req.pipe(git.stdin)
    git.stdin.on('error', () => {})
    res.on('close', () => git.kill())
    void (async () => {
      let head = Buffer.alloc(0)
      let begun = false
      for await (const chunk of git.stdout) {
        let body = chunk
        if (!begun) {
          head = Buffer.concat([head, chunk])
          const end = head.indexOf('\r\n\r\n')
          if (end < 0) continue
          const headers = head.subarray(0, end).toString().split('\r\n').map((line) => line.split(/: (.*)/s))
          res.statusCode = Number(headers.find(([name]) => name === 'Status')?.[1]?.slice(0, 3) ?? 200)
          for (const [name, value] of headers) if (name !== 'Status') res.setHeader(name, value)
          begun = true
          body = head.subarray(end + 4)
        }
        for (let at = 0; at < body.length; at += 65536) {
          if (res.destroyed) return
          res.write(body.subarray(at, at + 65536))
          if (slow) await wait(110)
        }
      }
      res.end()
    })()
  })
  .listen(443, '127.0.0.1', () => console.log('git.acme.test is up'))
