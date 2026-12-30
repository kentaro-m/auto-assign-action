// The compatibility contract: what users observe for a given configuration and
// pull request. Each case runs the bundled dist/index.js the way GitHub Actions
// does, against a fake GitHub API.
//
// These tests record how the action behaves today, including behavior that may
// look odd. Changing an expectation here changes behavior for existing users.
//
// Build and package first, otherwise this tests the last release.
import { spawn } from 'child_process'
import * as fs from 'fs'
import * as http from 'http'
import * as os from 'os'
import * as path from 'path'
import * as yaml from 'js-yaml'

const entryPoint = path.resolve(__dirname, '../../dist/index.js')

interface Options {
  // An object, or raw YAML to pin down how the file is parsed. null: no file.
  config: object | string | null
  pullRequest?: object
  configurationPath?: string
  failReviewRequest?: boolean
}

interface Result {
  exitCode: number | null
  output: string
  requests: { method?: string; url?: string; body: any }[]
}

async function runAction({
  config,
  pullRequest,
  configurationPath = '.github/auto_assign.yml',
  failReviewRequest = false,
}: Options): Promise<Result> {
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
        if (config === null) {
          res.statusCode = 404
          res.end(JSON.stringify({ message: 'Not Found' }))
          return
        }
        const text = typeof config === 'string' ? config : yaml.safeDump(config)
        const content = Buffer.from(text).toString('base64')
        res.end(JSON.stringify({ content }))
        return
      }
      if (failReviewRequest && req.url?.endsWith('/requested_reviewers')) {
        res.statusCode = 422
        res.end(JSON.stringify({ message: 'Reviews may not be requested' }))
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
        'INPUT_CONFIGURATION-PATH': configurationPath,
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

const base = {
  addReviewers: true,
  addAssignees: false,
  reviewers: ['alice', 'bob', 'carol'],
  numberOfReviewers: 0,
}
const everyone = ['alice', 'bob', 'carol']

async function assignment(config: Options['config'], pullRequest?: object) {
  const result = await runAction({ config, pullRequest })
  expectSuccess(result)
  return assigned(result)
}

const nothing = { reviewers: undefined, assignees: undefined }

function expectSubset(actual: string[], size: number, from: string[]) {
  expect(actual).toHaveLength(size)
  expect(new Set(actual).size).toBe(size)
  expect(from).toEqual(expect.arrayContaining(actual))
}

describe('configuration file', () => {
  test('is read from the default path at the triggering commit', async () => {
    const result = await runAction({ config: base })

    expect(result.requests[0].url).toContain(
      `${encodeURIComponent('.github/auto_assign.yml')}?ref=abc123`
    )
  })

  test('can live at a custom path', async () => {
    const result = await runAction({
      config: base,
      configurationPath: 'config/reviewers.yml',
    })

    expect(result.requests[0].url).toContain('reviewers.yml')
  })

  test('fails the run when it does not exist', async () => {
    const result = await runAction({ config: null })

    expect(result.exitCode).toBe(1)
    expect(result.output).toContain('::error::')
  })
})

describe('reviewers', () => {
  test('0 means everyone listed', async () => {
    expect((await assignment(base)).reviewers).toEqual(everyone)
  })

  test('omitting numberOfReviewers picks exactly one (#144)', async () => {
    const { numberOfReviewers, ...config } = base

    expectSubset((await assignment(config)).reviewers, 1, everyone)
  })

  test('picks the requested number', async () => {
    const config = { ...base, numberOfReviewers: 2 }

    expectSubset((await assignment(config)).reviewers, 2, everyone)
  })

  test('picks everyone when asked for more than are listed', async () => {
    const config = { ...base, numberOfReviewers: 10 }

    expectSubset((await assignment(config)).reviewers, 3, everyone)
  })

  test('never picks the author, ignoring case', async () => {
    const config = { ...base, reviewers: ['AUTHOR', 'alice'] }

    expect((await assignment(config)).reviewers).toEqual(['alice'])
  })

  test('makes no request when only the author is listed', async () => {
    const config = { ...base, reviewers: ['author'] }

    expect(await assignment(config)).toEqual(nothing)
  })

  test('adds none when addReviewers is false', async () => {
    expect(await assignment({ ...base, addReviewers: false })).toEqual(nothing)
  })
})

describe('assignees', () => {
  const config = {
    addReviewers: false,
    addAssignees: true,
    reviewers: ['alice', 'bob'],
    assignees: ['carol', 'dave'],
    numberOfReviewers: 0,
  }

  test('come from the assignees list', async () => {
    expect((await assignment(config)).assignees).toEqual(['carol', 'dave'])
  })

  test('come from the reviewers list when assignees is omitted', async () => {
    const { assignees, ...rest } = config

    expect((await assignment(rest)).assignees).toEqual(['alice', 'bob'])
  })

  test('numberOfAssignees overrides numberOfReviewers', async () => {
    const result = await assignment({ ...config, numberOfAssignees: 1 })

    expectSubset(result.assignees, 1, ['carol', 'dave'])
  })

  test('numberOfAssignees: 0 falls back to numberOfReviewers', async () => {
    const result = await assignment({
      ...config,
      numberOfReviewers: 1,
      numberOfAssignees: 0,
    })

    expectSubset(result.assignees, 1, ['carol', 'dave'])
  })

  test("'author' assigns the pull request author", async () => {
    const result = await assignment({ ...config, addAssignees: 'author' })

    expect(result.assignees).toEqual(['author'])
  })

  test('any other string warns and assigns nobody', async () => {
    const result = await runAction({
      config: { ...config, addAssignees: 'someone' },
    })

    expect(result.exitCode).toBe(0)
    expect(result.output).toContain('::warning::')
    expect(assigned(result)).toEqual(nothing)
  })
})

describe('groups', () => {
  const groups = { a: ['a1', 'a2', 'a3'], b: ['b1', 'b2', 'b3'] }

  function expectPerGroup(actual: string[], size: number) {
    expect(actual).toHaveLength(size * 2)
    for (const members of Object.values(groups)) {
      expectSubset(
        actual.filter((user) => members.includes(user)),
        size,
        members
      )
    }
  }

  test('numberOfReviewers applies to each review group', async () => {
    const result = await assignment({
      ...base,
      useReviewGroups: true,
      reviewGroups: groups,
      numberOfReviewers: 2,
    })

    expectPerGroup(result.reviewers, 2)
  })

  test('numberOfAssignees applies to each assignee group', async () => {
    const result = await assignment({
      addAssignees: true,
      useAssigneeGroups: true,
      assigneeGroups: groups,
      numberOfAssignees: 1,
    })

    expectPerGroup(result.assignees, 1)
  })

  test.each(['useReviewGroups', 'useAssigneeGroups'])(
    '%s without its groups fails the run',
    async (flag) => {
      const result = await runAction({ config: { ...base, [flag]: true } })

      expect(result.exitCode).toBe(1)
      expect(result.output).toContain('::error::')
    }
  )
})

describe('skipping', () => {
  const skipped = { ...base, skipKeywords: ['wip', '作業中'] }

  test.each(['WIP: add feature', '作業中の変更'])(
    'skips a title containing a keyword: %s',
    async (title) => {
      expect(await assignment(skipped, { title })).toEqual(nothing)
    }
  )

  test('skips drafts by default', async () => {
    expect(await assignment(base, { draft: true })).toEqual(nothing)
  })

  test('runs on drafts with runOnDraft', async () => {
    const config = { ...base, runOnDraft: true }

    expect((await assignment(config, { draft: true })).reviewers).toEqual(
      everyone
    )
  })

  const labels = (...names: string[]) => ({
    labels: names.map((name) => ({ name })),
  })
  const filtered = {
    ...base,
    filterLabels: { include: ['ready'], exclude: ['blocked'] },
  }

  test('runs when an include label is present', async () => {
    const result = await assignment(filtered, labels('ready'))

    expect(result.reviewers).toEqual(everyone)
  })

  test.each([
    ['no label', []],
    ['a label in another case', ['Ready']],
    ['an exclude label as well', ['ready', 'blocked']],
  ])('skips with %s', async (_, names) => {
    expect(await assignment(filtered, labels(...names))).toEqual(nothing)
  })
})

describe('failures', () => {
  test('a rejected review request warns and still adds assignees', async () => {
    const result = await runAction({
      config: { ...base, addAssignees: true },
      failReviewRequest: true,
    })

    expect(result.exitCode).toBe(0)
    expect(result.output).toContain('::warning::')
    expect(assigned(result).assignees).toEqual(everyone)
  })

  test('a missing reviewers list warns without failing', async () => {
    const result = await runAction({ config: { addReviewers: true } })

    expect(result.exitCode).toBe(0)
    expect(result.output).toContain('::warning::')
  })
})

// How the YAML itself is read. An upgrade of the parser must not change these.
describe('YAML parsing', () => {
  const lines = (...extra: string[]) =>
    ['addReviewers: true', 'reviewers: [alice]', ...extra].join('\n')

  // 'no' and 'off' are read as non-empty strings, so they switch the option on.
  test.each(['yes', 'on', 'no', 'off'])(
    'runOnDraft: %s runs on drafts',
    async (value) => {
      const config = lines(`runOnDraft: ${value}`)

      expect((await assignment(config, { draft: true })).reviewers).toEqual([
        'alice',
      ])
    }
  )

  test('runOnDraft: false skips drafts', async () => {
    const config = lines('runOnDraft: false')

    expect(await assignment(config, { draft: true })).toEqual(nothing)
  })

  test('supports anchors and merge keys', async () => {
    const config = [
      'defaults: &defaults',
      '  addReviewers: true',
      '  reviewers: [alice]',
      '<<: *defaults',
    ].join('\n')

    expect((await assignment(config)).reviewers).toEqual(['alice'])
  })

  test('rejects duplicate keys', async () => {
    const result = await runAction({
      config: lines('reviewers: [bob]'),
    })

    expect(result.exitCode).toBe(1)
  })
})
