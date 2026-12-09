// SEC-PATH (0.4.17): main.ts's FIRST import, so it runs before any module looks a program up or starts one. When the
// sessions are another user (the container: the server is `upa`, they are `agent`), this process's PATH becomes the
// system's folders only; the PATH it was given is kept for the sessions (UPA_SESSION_PATH). server/safeenv.ts.
import { hardenServerPath } from './safeenv.ts';

hardenServerPath();
