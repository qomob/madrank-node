import { readFileSync } from 'node:fs'
import { installationIdPath } from './identity.mjs'

// Management links are credentials. Never save them to node-state or follow
// redirects carrying an installation ID. A withdrawal needs no manage claim.
export async function top5(flags, confirm) {
  const url = new URL(flags.endpoint)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.username || url.password || !(url.protocol === 'https:' || (local && url.protocol === 'http:'))) {
    throw new Error('Use HTTPS or a loopback test endpoint.')
  }
  const purpose = flags.withdraw ? 'withdraw' : 'manage'
  const action = flags.withdraw ? 'withdraw your product and revoke management links' : 'create a private 15-minute management link'
  const question = 'Send your installation ID to ' + url.origin + ' to ' + action + '?'
  if (flags.dryRun) {
    console.log('Dry run: ' + question)
    return
  }
  if (!flags.yes && (flags.json || !process.stdin.isTTY || !await confirm(question + ' [y/N]'))) {
    console.error('No data sent. Confirmation required. ' + question + ' Use --yes to confirm.')
    process.exitCode = 2
    return
  }
  let anonId
  try {
    anonId = readFileSync(installationIdPath(), 'utf8').trim()
  } catch {
    throw new Error('Run madrank-node join on this device first.')
  }
  const res = await fetch(url.origin + '/api/top5/claim/start', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ anonId, purpose }),
  })
  const data = await res.json()
  if (data.error === 'TOP5_WRITES_DISABLED') throw new Error('Submissions are paused. You can still use top5 --withdraw.')
  if (!res.ok || !data.ok || data.purpose !== purpose || !/^mc_[A-Za-z0-9_-]{43}$/.test(data.claimToken)) {
    throw new Error('Could not authorize ' + purpose + ' (HTTP ' + res.status + ').')
  }
  if (flags.withdraw) {
    const result = await fetch(url.origin + '/api/top5/product/withdraw', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
      headers: { Authorization: 'Bearer ' + data.claimToken },
    })
    if (!result.ok || !(await result.json()).ok) throw new Error('Withdrawal could not be confirmed.')
    console.log(flags.json ? JSON.stringify({ status: 'withdrawn' }) : 'Withdrawn. Management links revoked.')
    return
  }
  const manageUrl = url.origin + '/top5#token=' + data.claimToken
  console.log(flags.json ? JSON.stringify({ manageUrl, expiresAt: data.expiresAt })
    : 'Private link (15 minutes). Do not share it.\n' + manageUrl)
}
