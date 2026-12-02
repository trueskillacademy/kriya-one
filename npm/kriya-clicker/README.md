# kriya-clicker

Join this computer to Kriya as a **clicker only**: Kriya may read its presenter (clicker) for you, and runs no jobs on
it.

```sh
npx -y https://kriya-ai.web.app/kriya-clicker.tgz join https://your-kriya.example ABCD-EFGH-JKLM --name laptop
npx -y https://kriya-ai.web.app/kriya-clicker.tgz learn     # kriya-host clicker learn
npx -y https://kriya-ai.web.app/kriya-clicker.tgz status    # stop | start | update | uninstall
```

It runs the same program as kriya-host (`kriya-host join … --clicker-only`), downloaded from the Kriya portal and
checked against its SHA256SUMS.
