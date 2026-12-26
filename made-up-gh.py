#!/usr/bin/env python3
"""A made-up `gh`: its pull requests are in a file, and nothing here opens a connection."""
import fcntl, json, os, sys, time

DAY, LOG = os.environ['TRY_GH_DAY'], os.environ['TRY_GH_LOG']
args = sys.argv[1:]
lock = open(DAY + '.lock', 'w')
fcntl.flock(lock, fcntl.LOCK_EX)
with open(LOG, 'a') as log:
    log.write(json.dumps(args) + '\n')


def end(code, out='', err=''):
    sys.stdout.write(out)
    sys.stderr.write(err)
    sys.exit(code)


def value(name):
    return args[args.index(name) + 1] if name in args else None


def unknown():
    with open(LOG, 'a') as log:
        log.write(json.dumps(['UNKNOWN', *args]) + '\n')
    end(2, err='the made-up gh does not know this\n')


if args == ['--version']:
    end(0, 'gh version 0.0.0 (made up)\n')
if args[:2] == ['api', 'user']:
    end(0, 'ada\n')
if args[:1] != ['pr'] or value('-R') != 'acme/shop':
    unknown()

if os.path.exists(DAY + '.down'):
    end(1, err='error connecting to api.github.com\n')
with open(DAY) as file:
    pulls = json.load(file)
fields = (value('--json') or '').split(',')
what = args[1]


def seen(pull):
    lacks = [name for name in fields if name not in pull]
    if lacks:
        end(1, err='Unknown JSON field: %s\n' % lacks[0])
    return {name: pull[name] for name in fields}


def save():
    with open(DAY + '.new', 'w') as file:
        json.dump(pulls, file)
    os.replace(DAY + '.new', DAY)


if what == 'list':
    end(0, json.dumps([seen(p) for p in pulls.values() if p['headRefName'] == value('--head')]))
pull = pulls.get(args[2])
if pull is None:
    end(1, err='GraphQL: Could not resolve to a PullRequest\n')
if what == 'view':
    end(0, json.dumps(seen(pull)))
if what == 'checks':
    rows = pull['checks']
    if not rows:
        end(1, err="no checks reported on the '%s' branch\n" % pull['headRefName'])
    buckets = {row['bucket'] for row in rows}
    code = 1 if 'fail' in buckets else 8 if 'pending' in buckets else 0
    end(code, json.dumps([{name: row[name] for name in fields} for row in rows]))
if what == 'ready':
    draft = '--undo' in args
    pull.update(isDraft=draft, mergeStateStatus='DRAFT' if draft else 'CLEAN')
    save()
    end(0)
if what == 'merge':
    if '--disable-auto' in args:
        pull['autoMergeRequest'] = None
    elif value('--match-head-commit') != pull['headRefOid']:
        end(1, err='GraphQL: Head branch was modified. Review and try the merge again.\n')
    elif '--auto' in args:
        pull['autoMergeRequest'] = {'mergeMethod': 'SQUASH'}
    elif pull['state'] != 'OPEN' or pull['mergeStateStatus'] != 'CLEAN':
        end(1, err='Pull request is not mergeable\n')
    else:
        pull['state'] = 'MERGED'
    save()
    if pull.get('slow'):
        # Done, and the answer comes after whoever asked has given up.
        fcntl.flock(lock, fcntl.LOCK_UN)
        time.sleep(40)
    end(0)
unknown()
