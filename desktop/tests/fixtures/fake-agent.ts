// Expected CLI events travel in argv, not the production environment allowlist.
for (const event of JSON.parse(process.argv[2])) console.log(JSON.stringify(event));
