"""Prints a JSON summary of an exported bundle: root folder, file list, per file sha256, manifest."""
import hashlib, json, sys, zipfile
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None, 'zip CRC check failed'
names = z.namelist()
root = names[0].split('/')[0]
assert all(n.startswith(root + '/') for n in names), 'everything under one scan ID folder'
out = {'root': root, 'names': sorted(n.split('/', 1)[1] for n in names),
       'sha': {n.split('/', 1)[1]: hashlib.sha256(z.read(n)).hexdigest() for n in names},
       'manifest': json.loads(z.read(root + '/manifest.json')),
       'readme': z.read(root + '/README.txt').decode()}
print(json.dumps(out))
