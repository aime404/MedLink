import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  LOGIN_FEATURES,
  buildLoginPayload,
  mapLoginErrorMessage,
  validateLoginForm,
} from '../src/utils/loginHelpers.js';

describe('loginHelpers — MEDLINK staff sign-in validation & payload helpers', () => {
  it('validates empty email, malformed email, and missing password cleanly', () => {
    const empty = validateLoginForm({ email: '   ', password: '' });
    assert.equal(empty.email, 'Email address is required.');
    assert.equal(empty.password, 'Password is required.');

    const badEmail = validateLoginForm({ email: 'not-an-email', password: 'secret' });
    assert.equal(badEmail.email, 'Enter a valid email address.');
    assert.equal(badEmail.password, undefined);

    const valid = validateLoginForm({ email: 'admin@medlink.com', password: 'secret' });
    assert.deepEqual(valid, {});
  });

  it('builds normalized login payload without altering password characters', () => {
    const payload = buildLoginPayload({ email: '  Admin@MedLink.com ', password: ' MyP@ss 123 ' });
    assert.deepEqual(payload, {
      email: 'admin@medlink.com',
      password: ' MyP@ss 123 ',
    });
  });

  it('maps 429, 401, network, and generic errors consistently', () => {
    assert.match(mapLoginErrorMessage({ status: 429 }), /Too many login attempts/i);
    assert.equal(mapLoginErrorMessage({ status: 401 }), 'Invalid email or password.');
    assert.equal(
      mapLoginErrorMessage({ isNetworkError: true, message: 'Network unreachable' }),
      'Network unreachable'
    );
    assert.equal(mapLoginErrorMessage({ status: 500 }), 'Unable to sign in. Please try again.');
  });

  it('exposes the four canonical MEDLINK login feature highlights', () => {
    assert.deepEqual(
      LOGIN_FEATURES.map((f) => f.title),
      ['Patient Care', 'Secure Access', 'Real-time Reports', 'Better Health Outcomes']
    );
  });
});
