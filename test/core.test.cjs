const test = require('node:test');
const assert = require('node:assert/strict');
const {
  clearSecret,
  DEFAULT_MAIL_SETTINGS,
  isIPv4InSubnet,
  isPrivateIPv4,
  mergeSettings,
  validateHttpsUrl,
  validateMasterPassword
} = require('../core.cjs');

const initial = {
  wordpress: { url: '', username: '', password: '' },
  tavilyKey: '',
  claudeKey: '',
  geminiKey: '',
  mail: { ...DEFAULT_MAIL_SETTINGS }
};

test('requires HTTPS for WordPress and strips paths from the saved site origin', () => {
  assert.equal(validateHttpsUrl('https://example.com/wp-admin', 'موقع WordPress'), 'https://example.com');
  assert.throws(() => validateHttpsUrl('http://example.com', 'موقع WordPress'), /HTTPS/);
  assert.throws(() => validateHttpsUrl('https://user:pass@example.com', 'موقع WordPress'), /بيانات دخول/);
});

test('keeps an existing secret when the password field is left empty', () => {
  const saved = mergeSettings({
    ...initial,
    wordpress: { url: '', username: '', password: 'stored-secret' }
  }, {
    wordpress: { url: 'https://example.com', username: 'owner', password: '' }
  });
  assert.equal(saved.wordpress.password, 'stored-secret');
  assert.equal(saved.wordpress.url, 'https://example.com');
});

test('clears only the selected service secret', () => {
  const saved = {
    ...initial,
    wordpress: { url: 'https://example.com', username: 'owner', password: 'wp-secret' },
    claudeKey: 'claude-secret'
  };
  const cleared = clearSecret(saved, 'wordpress');
  assert.equal(cleared.wordpress.password, '');
  assert.equal(cleared.claudeKey, 'claude-secret');
});

test('requires a strong local master password', () => {
  assert.throws(() => validateMasterPassword('short'), /12/);
  assert.equal(validateMasterPassword('a-long-local-passphrase'), 'a-long-local-passphrase');
});



test('validates SMTP settings and keeps the existing password when omitted', () => {
  const saved = mergeSettings({
    ...initial,
    mail: { ...DEFAULT_MAIL_SETTINGS, password: 'stored-smtp-secret' }
  }, {
    mail: {
      from: 'system@example.com',
      to: 'owner@example.com',
      host: 'smtp.example.com',
      port: '587',
      secure: false,
      user: 'system',
      password: ''
    }
  });

  assert.equal(saved.mail.password, 'stored-smtp-secret');
  assert.equal(saved.mail.verified, false);
  assert.throws(() => mergeSettings(initial, {
    mail: {
      from: 'not-an-email',
      to: 'owner@example.com',
      host: 'smtp.example.com',
      port: 587,
      user: 'system',
      password: 'secret'
    }
  }), /بريدًا صحيحًا/);
  assert.throws(() => mergeSettings(initial, {
    mail: {
      from: 'system@example.com',
      to: 'owner@example.com',
      host: 'smtp.example.com',
      port: 70000,
      user: 'system',
      password: 'secret'
    }
  }), /منفذ SMTP/);
  assert.throws(() => mergeSettings(initial, {
    mail: {
      from: 'system@example.com',
      to: 'owner@example.com',
      host: 'smtp.example.com',
      port: 587,
      user: 'system',
      password: 'x'.repeat(4097)
    }
  }), /كلمة مرور SMTP/);
});

test('clears only the SMTP password and disables email notifications', () => {
  const saved = {
    ...initial,
    mail: {
      ...DEFAULT_MAIL_SETTINGS,
      password: 'smtp-secret',
      verified: true
    },
    claudeKey: 'claude-secret'
  };
  const cleared = clearSecret(saved, 'mail');
  assert.equal(cleared.mail.password, '');
  assert.equal(cleared.mail.verified, false);
  assert.equal(cleared.claudeKey, 'claude-secret');
});
