import { Router } from 'express';
import {
  BootstrapSetupSchema,
  ChangePasswordSchema,
  ForgotPasswordSchema,
  GoogleLoginSchema,
  LoginSchema,
  RefreshTokenSchema,
  ResetPasswordSchema,
  VerifyTwoFactorSchema,
} from '@insightloop/shared';
import { requireAuth } from '../../middleware/auth.js';
import { authIpRateLimiter, loginBruteForceLimiter } from '../../middleware/rateLimiter.js';
import { validateRequest } from '../../middleware/validate.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { AuthController } from './auth.controller.js';

export const authRouter = Router();

authRouter.get('/setup/status', asyncHandler(AuthController.setupStatus));

authRouter.post(
  '/setup/bootstrap',
  authIpRateLimiter,
  validateRequest({
    body: BootstrapSetupSchema,
    customErrorMessage: 'Valid owner details and strong password are required for initial setup.',
  }),
  asyncHandler(AuthController.bootstrap)
);

authRouter.post(
  '/login',
  authIpRateLimiter,
  loginBruteForceLimiter,
  validateRequest({
    body: LoginSchema,
    customErrorMessage: 'Invalid email or password.',
  }),
  asyncHandler(AuthController.login)
);

authRouter.post('/signup', authIpRateLimiter, asyncHandler(AuthController.signup));

authRouter.post(
  '/refresh',
  authIpRateLimiter,
  validateRequest({
    body: RefreshTokenSchema,
    customErrorMessage: 'Refresh token is required.',
  }),
  asyncHandler(AuthController.refresh)
);

authRouter.post(
  '/forgot-password',
  authIpRateLimiter,
  validateRequest({ body: ForgotPasswordSchema }),
  asyncHandler(AuthController.forgotPassword)
);

authRouter.post(
  '/reset-password',
  authIpRateLimiter,
  validateRequest({ body: ResetPasswordSchema }),
  asyncHandler(AuthController.resetPassword)
);

authRouter.post(
  '/google',
  authIpRateLimiter,
  validateRequest({
    body: GoogleLoginSchema,
    customErrorMessage: 'Invalid or expired Google credential.',
  }),
  asyncHandler(AuthController.google)
);

authRouter.get('/me', requireAuth, asyncHandler(AuthController.me));
authRouter.post('/logout', requireAuth, asyncHandler(AuthController.logout));
authRouter.post('/logout-all', requireAuth, asyncHandler(AuthController.logoutAll));
authRouter.post(
  '/change-password',
  requireAuth,
  validateRequest({ body: ChangePasswordSchema }),
  asyncHandler(AuthController.changePassword)
);
authRouter.post('/2fa/setup', requireAuth, asyncHandler(AuthController.setupTwoFactor));
authRouter.post(
  '/2fa/enable',
  requireAuth,
  validateRequest({ body: VerifyTwoFactorSchema }),
  asyncHandler(AuthController.enableTwoFactor)
);
authRouter.post(
  '/2fa/disable',
  requireAuth,
  validateRequest({ body: VerifyTwoFactorSchema }),
  asyncHandler(AuthController.disableTwoFactor)
);
