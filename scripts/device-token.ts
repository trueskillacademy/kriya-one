// Device tokens for a standalone upa (no launchpad): `node scripts/device-token.ts add "Pixel 8"` prints a new
// token once; `list` and `revoke <id|name>` manage $UPA_HOME/state/devices.json. Under the launchpad, make devices in
// its Settings → Devices instead (they work on every agent). The running server picks changes up at once.
import { addLocalDevice, localDevicesFile, readDevices, revokeLocalDevice } from '../server/devices.ts';

const [cmd, ...rest] = process.argv.slice(2);
try {
  if (cmd === 'add') {
    const { device, token } = addLocalDevice(rest.join(' '));
    console.log(`Device ${device.name} (${device.id}) added to ${localDevicesFile()}.\nToken (shown once):\n\n  ${token}\n`);
  } else if (cmd === 'list') {
    for (const d of readDevices(localDevicesFile())) console.log(`${d.id}\t${d.name}\t${d.createdAt}`);
  } else if (cmd === 'revoke') {
    const d = revokeLocalDevice(rest.join(' '));
    console.log(`Revoked ${d.name} (${d.id}).`);
  } else {
    console.log('usage: node scripts/device-token.ts add <name> | list | revoke <id|name>   (UPA_HOME selects the data folder)');
    process.exitCode = cmd ? 1 : 0;
  }
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
}
