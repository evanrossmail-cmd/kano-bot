# Move Kanto to the Mac mini

The mini runs Hermes, the scheduler, the Linux computer and the shared workspace. The MacBook stays a native client.

## Before downtime

Transfer the preparation folder privately. Its backup includes conversations and may include credentials from Hermes profiles. On the mini, open Terminal in the transferred folder and run:

```sh
shasum -a 256 -c SHA256SUMS
git clone kano-source.bundle ~/Kano-development
git clone ~/Kano-development ~/Kano-live
cd ~/Kano-live
npm ci && npm run build && scripts/install-hermes.sh
```

Use new clone directories. The mini needs Git, Node 22.12 or newer, Xcode Command Line Tools, Tailscale and Lima. Prefer the same macOS short account name and home path. Attachments, project and experiment paths, and VM configuration may contain absolute paths. If the home path differs, reconcile those references before switching clients. Back up any existing Kanto workspace on the mini separately.

## Switch hosts

1. Finish active work and save Linux applications. Quit Kanto on the MacBook. From its project, run `scripts/kano-service.sh uninstall` to retire both login services, and confirm the local health endpoint stops answering. Stop the Linux computer with `scripts/kano-vm.sh stop`. This is the downtime step.
2. Create a **fresh** backup with `scripts/kano-backup.sh` and transfer it privately. Transfer the stopped `~/.kanobot/vm` separately, preserving hidden files, permissions, links and sparse disks. Verify compatible CPU architecture, Lima version, paths and disk capacity. Keep the original until an existing Linux file opens on the mini. If the disk is incompatible, transfer guest files into a compatible VM.
3. On the mini, run `~/Kano-live/scripts/kano-restore.sh /path/to/final-backup.tar.gz`. Migrate Kanto Keychain items or re-enter credentials locally. Use the same Composio project. Check Vault grants, provider sign-ins and connected apps. Keep credentials out of chat.
4. On the mini, inspect `tailscale serve status` and confirm the HTTPS root is available for Kanto. Run `tailscale serve --bg 8787`. Set `KANO_PUBLIC_URL` in `~/.kanobot/kano.env` to its private HTTPS origin, preserving other settings. Update the Google OAuth redirect registration for this origin using docs/SIGNIN-AND-APPS.md. Use the existing owner passphrase to sign in if needed.
5. Run `~/Kano-live/scripts/kano-service.sh install` and `~/Kano-live/scripts/kano-health.sh`. Keep the mini logged in and awake. On the MacBook choose Kanto Bot → Settings (⌘,) → Another Mac, enter the HTTPS origin, save, reopen and sign in.
6. Open an existing conversation, attachment and Linux file. Check agent settings, connected apps and the next routine. Send a message and open it from both Macs. If reverting, stop the mini service, preserve any new activity, then reinstall the old service on the MacBook and select This Mac. Retain the original data until all checks pass.

## Agent updates

On the mini, register the absolute path of **Kano-development** in Settings → Related → Projects as “Kanto Bot”. Use a coding agent with local workspace execution. Ask it to propose an experiment for this project. Review the approaches and check command before starting. Review the resulting diff and checks in Experiments, then approve the change. This merges the agent’s revision into the development clone.

For a release, review the commit with `git show`. On the mini, after active runs finish, publish that revision from a separate directory:

```sh
cd ~/Kano-development
revision=$(git rev-parse HEAD)
release="$HOME/Kano-releases/$revision"
mkdir -p "$HOME/Kano-releases"
git clone --no-local . "$release" &&
  git -C "$release" checkout --detach "$revision" &&
  (cd "$release" && npm ci && npm run build && npm test &&
   scripts/kano-service.sh check && scripts/kano-backup.sh &&
   scripts/kano-service.sh install)
```

The installer checks service health. Keep the previous release directory. To roll back, reinstall the service from that directory. For an incompatible database migration, preserve newer activity and restore the pre-update backup before starting the older version.

For a change to the native interface, also build the reviewed revision with `scripts/install-mac-app.sh` on a compatible Mac. Quit and replace the app on each client, then reopen it. The agent can prepare code and you can approve it from the MacBook. Installing releases remains an owner action.
