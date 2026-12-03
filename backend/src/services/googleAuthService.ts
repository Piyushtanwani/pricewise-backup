import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import prisma from '../utils/prisma';
import { env } from '../config/env';
import { HttpError } from '../utils/http';
import { signToken } from '../middlewares/auth';
import { publicUser } from '../controllers/authController';

export interface GoogleAuthPayload {
  credential?: string; // Google ID Token (from Google Identity Services)
  code?: string;       // Authorization Code (from OAuth 2.0 flow)
  redirectUri?: string;
  accessToken?: string;
}

export interface GoogleUserInfo {
  email: string;
  name: string;
  picture?: string;
  googleId: string;
}

const assertGoogleClientMatch = (aud?: string, azp?: string): void => {
  if (!env.google.clientId) {
    if (env.nodeEnv === 'production') {
      throw new HttpError(500, 'Google OAuth client ID is not configured on the server.');
    }
    return;
  }
  const isMatchingAudience = aud === env.google.clientId || azp === env.google.clientId;
  if (!isMatchingAudience) {
    throw new HttpError(401, 'Unauthorized: Google token audience does not match server Client ID.');
  }
};

const isEmailVerifiedFlag = (val: unknown): boolean => val === true || val === 'true';

/**
 * Verifies a Google ID Token using Google's tokeninfo endpoint and validates
 * issuer, expiration, audience, verified email, and stable subject identifier.
 */
export async function verifyGoogleIdToken(idToken: string): Promise<GoogleUserInfo> {
  const res = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`);
  if (!res.ok) {
    throw new HttpError(401, 'Invalid Google ID token.');
  }

  const payload: any = await res.json();
  if (!payload.email || typeof payload.sub !== 'string' || !payload.sub.trim()) {
    throw new HttpError(401, 'Google token is missing required identity claims.');
  }

  if (payload.iss && payload.iss !== 'accounts.google.com' && payload.iss !== 'https://accounts.google.com') {
    throw new HttpError(401, 'Unauthorized: Invalid Google token issuer.');
  }

  if (payload.exp !== undefined && Number(payload.exp) * 1000 <= Date.now()) {
    throw new HttpError(401, 'Unauthorized: Google ID token has expired.');
  }

  assertGoogleClientMatch(payload.aud, payload.azp);

  if (!isEmailVerifiedFlag(payload.email_verified)) {
    throw new HttpError(401, 'Unauthorized: Google account email address is not verified.');
  }

  return {
    email: String(payload.email).toLowerCase(),
    name: payload.name || String(payload.email).split('@')[0],
    picture: payload.picture,
    googleId: payload.sub,
  };
}

/**
 * Verifies a Google OAuth2 access token via tokeninfo (checking audience/client, expiry,
 * email_verified, and sub) before fetching profile claims from userinfo.
 */
export async function verifyGoogleAccessToken(accessToken: string): Promise<GoogleUserInfo> {
  const tokenInfoRes = await fetch(
    `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(accessToken)}`,
  );
  if (!tokenInfoRes.ok) {
    throw new HttpError(401, 'Invalid or expired Google access token.');
  }

  const tokenInfo: any = await tokenInfoRes.json();
  if (!tokenInfo.email || typeof tokenInfo.sub !== 'string' || !tokenInfo.sub.trim()) {
    throw new HttpError(401, 'Google access token is missing required identity claims.');
  }

  if (tokenInfo.expires_in !== undefined && Number(tokenInfo.expires_in) <= 0) {
    throw new HttpError(401, 'Google access token has expired.');
  }

  assertGoogleClientMatch(tokenInfo.aud, tokenInfo.azp);

  if (!isEmailVerifiedFlag(tokenInfo.email_verified)) {
    throw new HttpError(401, 'Unauthorized: Google account email address is not verified.');
  }

  const userInfoRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!userInfoRes.ok) {
    throw new HttpError(401, 'Failed to fetch verified user profile from Google.');
  }

  const data: any = await userInfoRes.json();
  if (data.sub && data.sub !== tokenInfo.sub) {
    throw new HttpError(401, 'Google token identity mismatch.');
  }
  if (data.email_verified === false || data.email_verified === 'false') {
    throw new HttpError(401, 'Unauthorized: Google account email address is not verified.');
  }

  const email = String(data.email || tokenInfo.email).toLowerCase();
  return {
    email,
    name: data.name || email.split('@')[0],
    picture: data.picture,
    googleId: tokenInfo.sub,
  };
}

/**
 * Exchanges an authorization code for Google user details
 */
export async function exchangeGoogleCode(code: string, redirectUri: string): Promise<GoogleUserInfo> {
  if (!env.google.clientId || !env.google.clientSecret) {
    throw new HttpError(500, 'Google OAuth credentials are not configured on the server.');
  }

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: env.google.clientId,
      client_secret: env.google.clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    }),
  });

  if (!tokenRes.ok) {
    throw new HttpError(401, 'Failed to exchange Google authorization code.');
  }

  const tokenData: any = await tokenRes.json();
  if (tokenData.id_token) {
    return verifyGoogleIdToken(tokenData.id_token);
  }

  if (tokenData.access_token) {
    return verifyGoogleAccessToken(tokenData.access_token);
  }

  throw new HttpError(401, 'Google authorization response did not include a valid token.');
}

/**
 * Authenticates or auto-provisions a user account via Google OAuth
 */
export async function authenticateWithGoogle(payload: GoogleAuthPayload) {
  let googleUser: GoogleUserInfo;

  if (payload.credential) {
    googleUser = await verifyGoogleIdToken(payload.credential);
  } else if (payload.code) {
    const fallbackOrigin = env.corsOrigins[0] || 'http://localhost:5173';
    const redirectUri = payload.redirectUri || `${fallbackOrigin.replace(/\/+$/, '')}/auth/callback`;
    googleUser = await exchangeGoogleCode(payload.code, redirectUri);
  } else if (payload.accessToken) {
    googleUser = await verifyGoogleAccessToken(payload.accessToken);
  } else {
    throw new HttpError(400, 'Missing Google credential or authorization code.');
  }

  // Find or create user in database
  let user = await prisma.user.findUnique({
    where: { email: googleUser.email },
  });

  if (!user) {
    const randomUnusablePassword = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10);
    user = await prisma.user.create({
      data: {
        email: googleUser.email,
        name: googleUser.name,
        password: randomUnusablePassword,
        hasPassword: false,
        googleId: googleUser.googleId,
      },
    });
  } else {
    if (user.isBanned) {
      throw new HttpError(403, 'Your account has been suspended. Please contact support.');
    }
    if (user.password === 'GUEST_NO_PASSWORD') {
      const randomUnusablePassword = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10);
      user = await prisma.user.update({
        where: { id: user.id },
        data: {
          name: googleUser.name || user.name,
          password: randomUnusablePassword,
          hasPassword: false,
          googleId: googleUser.googleId,
        },
      });
    } else if (!user.googleId) {
      user = await prisma.user.update({
        where: { id: user.id },
        data: { googleId: googleUser.googleId },
      });
    }
  }

  if (user.isBanned) {
    throw new HttpError(403, 'Your account has been suspended. Please contact support.');
  }

  const token = signToken(user);
  return {
    token,
    user: publicUser(user),
  };
}
