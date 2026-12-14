// Loaded only in the disposable integration server and its enrollment process.
// Capture mail locally so the test can use a real, randomly generated code.
import nodemailer from 'nodemailer';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const home = process.env.KANO_HOME;
assert.equal(process.env.KANO_TEST_MODE, '1');
assert.ok(home && /\/kano-it-[^/]+$/.test(home));
nodemailer.createTransport = options => {
  assert.equal(options.host, 'smtp.gmail.com');
  assert.equal(options.port, 465);
  assert.equal(options.secure, true);
  assert.equal(options.tls.rejectUnauthorized, true);
  assert.equal(options.auth.user, 'fixture@example.invalid');
  assert.equal(options.auth.pass, 'abcdefghijklmnop');
  return {
    async sendMail({ from, to, text }) {
      assert.equal(from.address, options.auth.user);
      assert.equal(to, options.auth.user);
      const code = text.match(/\b\d{8}\b/)?.[0];
      if (code) writeFileSync(join(home, 'test-inbox'), code, { mode: 0o600 });
    }
  };
};
