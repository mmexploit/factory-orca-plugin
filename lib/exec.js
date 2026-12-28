import { execFile } from 'node:child_process'

/** Runs a program without a shell and returns its output. */
export function exec(file        , args          , cwd         , timeout = 120_000, env                         )                  {
  return new Promise((resolve, reject) => {
    execFile(file, args, { cwd, timeout, ...(env ? { env: { ...process.env, ...env } } : {}), maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(new Error(`${file} ${args.slice(0, 3).join(' ')}: ${(stderr || stdout || err.message).trim().slice(0, 800)}`), { code: err.code }))
      else resolve(stdout.trim())
    })
  })
}
