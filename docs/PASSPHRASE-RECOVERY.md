# Reset your Kanto passphrase with Gmail

You can set this up after forgetting your passphrase. You need access to the
Mac account running the workspace and a Gmail inbox you control. Only that Mac
account can set or replace the recovery inbox. Someone who reaches the sign-in
page cannot choose where Kanto sends the code.

## 1. Update the workspace Mac

Use the Mac running the Kanto service. If your iPhone connects to a Mac mini,
run these steps on that mini. Use a private Terminal window there or your
usual trusted SSH session. Keep an existing signed-in Kanto session open until
you finish setup.

For the standard background service, this command opens its project folder.

```sh
cd "$(/usr/libexec/PlistBuddy -c 'Print :WorkingDirectory' "$HOME/Library/LaunchAgents/com.kanobot.server.plist")"
```

If the service is already running the recovery update, skip to step 2.
Otherwise, update that checkout to the version containing this feature first.
If you received the server-only patch, copy it to Downloads on the Mac mini
and apply it from the project folder with the following command. Skip this
command if you already updated the checkout. If the check fails, stop and
check the project version before continuing.

```sh
git apply --check "$HOME/Downloads/kano-gmail-recovery.patch" && git apply "$HOME/Downloads/kano-gmail-recovery.patch"
```

From the updated project folder, install the dependencies, build and restart
the service when a brief interruption is convenient.

```sh
npm ci && npm run build && bash scripts/kano-service.sh restart
```

The web sign-in page gets the new feature with the server. You can use it
immediately in a private browser window at your normal private HTTPS workspace
address, or at `http://localhost:8787` on the host with default settings.
For the native button, rebuild the [iPhone app](../mobile/ios/README.md)
or the [Mac app](MAC-APP.md). Older clients can sign in with the new passphrase.

## 2. Verify your Gmail inbox once

1. Choose a private Gmail account. Anyone who can read your recovery email
   can reset Kanto. Use a dedicated inbox that your agents cannot read.
2. Turn on [Google 2-Step Verification](https://myaccount.google.com/security)
   if necessary. Go to [Google App Passwords](https://myaccount.google.com/apppasswords),
   create one named **Kanto recovery**, and keep the 16-character value private.
   Some accounts cannot create app passwords. See [Google's eligibility guidance](https://support.google.com/accounts/answer/185833?hl=en).
3. In the same project folder on the workspace Mac, run the command below.

   ```sh
   npm run setup:recovery
   ```

4. Check the workspace database path shown by the command. Enter your Gmail
   address and paste the dedicated Google app password when prompted. The
   password stays hidden while you type. Never enter your regular Google
   password or share passwords or verification codes in chat.
5. Check Gmail for **Verify your Kanto Bot recovery email**. Type its 8-digit
   code into that same Terminal window. Wait for **Email verified**. Setup
   leaves the current passphrase and active sessions unchanged.

If you use a custom `KANO_HOME`, run the command with the same value as your
service. If you see “No workspace here”, check you are on the right Mac and
signed in to the account that runs Kanto. Keep the existing database in place.

## 3. Reset and sign in

1. Open Kanto's sign-in page. Select **Forgot passphrase?** → **Email me a code**.
2. Find **Your Kanto Bot passphrase reset code** in Gmail. Use this fresh
   code in the app. The earlier Terminal code only verifies the inbox.
3. Enter a new passphrase of 10 to 400 characters twice and select **Reset
   passphrase**. This ends all existing sign-in sessions and preserves your
   chats, agents and settings. Kanto also emails a change notification.
4. Select **Back to sign in** and use the new passphrase on each device.

Codes work once, last 10 minutes and allow five attempts. Only the newest
successfully sent code works. If you closed the form, select **I already have
a code**. You can request a replacement after 60 seconds, up to five requests
per hour. Restarting the server invalidates outstanding codes.

## Change or remove recovery

Run `npm run setup:recovery` again to verify a replacement. The existing
mailbox remains active until the new code is verified. To turn recovery off,
run `npm run setup:recovery -- --disable` and type `DISABLE`. Revoke the
old app password in Google when it is no longer needed.

Kanto sends mail to the verified account through Gmail over TLS. It stores the
address and app password in an encrypted file under `$KANO_HOME/data/recovery`.
The same Mac account has the encryption key. Protect the host account and
backups, which include both files. If you suspect someone else has access,
secure the mailbox and revoke the app password in Google before setting up
recovery again.
