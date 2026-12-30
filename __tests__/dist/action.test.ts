// Runs the bundled dist/index.js the way GitHub Actions does, against a fake
// GitHub API. Build and package first, otherwise this tests the last release.
import { spawn } from 'child_process'
import * as fs from 'fs'
import * as http from 'http'
import * as os from 'os'
import * as path from 'path'
import * as yaml from 'js-yaml'

const entryPoint = path.resolve(__dirname, '../../dist/index.js')

interface Options {
  config: object
  pullRequest?: object
}

interface Result {
  exitCode: number | null
  output: string
  requests: { method?: string; url?: string; body: any }[]
}

async function runAction({ config, pullRequest }: Options): Promise<Result> {
  const requests: Result['requests'] = []
  const server = http.createServer((req, res) => {
    let data = ''
    req.on('data', (chunk) => (data += chunk))
    req.on('end', () => {
      requests.push({
        method: req.method,
        url: req.url,
        body: data ? JSON.parse(data) : undefined,
      })
      res.setHeader('content-type', 'application/json')
      if (req.method === 'GET' && req.url?.startsWith('/repos/o/r/contents/')) {
        const content = Buffer.from(yaml.safeDump(config)).toString('base64')
        res.end(JSON.stringify({ content }))
        return
      }
      res.statusCode = 201
      res.end('{}')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-assign-'))
  const eventPath = path.join(dir, 'event.json')
  fs.writeFileSync(
    eventPath,
    JSON.stringify({
      number: 1,
      pull_request: {
        number: 1,
        title: 'Add feature',
        draft: false,
        user: { login: 'author' },
        labels: [],
        ...pullRequest,
      },
      repository: { name: 'r', owner: { login: 'o' } },
    })
  )

  try {
    // The environment is built from scratch so that a real token or API URL
    // on the host never reaches the action.
    const child = spawn(process.execPath, [entryPoint], {
      env: {
        'INPUT_REPO-TOKEN': 'dummy',
        'INPUT_CONFIGURATION-PATH': '.github/auto_assign.yml',
        GITHUB_API_URL: `http://127.0.0.1:${port}`,
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_REPOSITORY: 'o/r',
        GITHUB_SHA: 'abc123',
      },
    })
    let output = ''
    child.stdout.on('data', (chunk) => (output += chunk))
    child.stderr.on('data', (chunk) => (output += chunk))
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      child.on('error', reject)
      child.on('close', resolve)
    })
    return { exitCode, output, requests }
  } finally {
    server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

function assigned(result: Result) {
  const posts = result.requests.filter((r) => r.method === 'POST')
  const find = (suffix: string) => posts.find((r) => r.url?.endsWith(suffix))
  return {
    reviewers: find('/pulls/1/requested_reviewers')?.body.reviewers,
    assignees: find('/issues/1/assignees')?.body.assignees,
  }
}

function expectSuccess(result: Result) {
  expect(result.exitCode).toBe(0)
  expect(result.output).not.toMatch(/::(warning|error)::/)
}

describe('dist/index.js', () => {
  test('adds reviewers and assignees', async () => {
    const result = await runAction({
      config: {
        addReviewers: true,
        addAssignees: true,
        reviewers: ['alice', 'bob'],
        assignees: ['carol'],
        numberOfReviewers: 0,
      },
    })

    expectSuccess(result)
    expect(result.requests[0].url).toContain('auto_assign.yml?ref=abc123')
    expect(assigned(result)).toEqual({
      reviewers: ['alice', 'bob'],
      assignees: ['carol'],
    })
  })

  test('never picks the pull request author', async () => {
    const result = await runAction({
      config: {
        addReviewers: true,
        addAssignees: false,
        reviewers: ['Author', 'alice'],
        numberOfReviewers: 0,
      },
    })

    expectSuccess(result)
    expect(assigned(result).reviewers).toEqual(['alice'])
  })

  test('does nothing on a draft pull request', async () => {
    const result = await runAction({
      config: {
        addReviewers: true,
        addAssignees: true,
        reviewers: ['alice'],
      },
      pullRequest: { draft: true },
    })

    expectSuccess(result)
    expect(result.requests.filter((r) => r.method !== 'GET')).toEqual([])
  })

  test('picks the requested number from each review group', async () => {
    const groups = { a: ['a1', 'a2', 'a3'], b: ['b1', 'b2', 'b3'] }
    const result = await runAction({
      config: {
        addReviewers: true,
        addAssignees: false,
        useReviewGroups: true,
        reviewGroups: groups,
        numberOfReviewers: 2,
      },
    })

    expectSuccess(result)
    const { reviewers } = assigned(result)
    expect(reviewers).toHaveLength(4)
    expect(new Set(reviewers).size).toBe(4)
    for (const members of Object.values(groups)) {
      expect(reviewers.filter((r) => members.includes(r))).toHaveLength(2)
    }
  })
})
