import type { Request, Response } from 'express';
import type {
  BootstrapSetupInput,
  ChangePasswordInput,
  ForgotPasswordInput,
  GoogleLoginInput,
  LoginInput,
  RefreshTokenInput,
  ResetPasswordInput,
  VerifyTwoFactorInput,
} from '@insightloop/shared';
import { getClientIp } from '../../middleware/rateLimiter.js';
import { AuthService, type AuthRequestMeta } from './auth.service.js';

function getMeta(req: Request): AuthRequestMeta {
  return {
    ipAddress: getClientIp(req),
    userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
    requestId: req.requestId ?? req.id ?? null,
    setupTokenHeader: typeof req.headers['x-setup-token'] === 'string' ? req.headers['x-setup-token'] : null,
  };
}

export class AuthController {
  static async setupStatus(_req: Request, res: Response): Promise<void> {
    const result = await AuthService.getSetupStatus();
    res.status(200).json(result);
  }

  static async bootstrap(req: Request, res: Response): Promise<void> {
    const input = req.body as BootstrapSetupInput;
    const result = await AuthService.bootstrap(input, getMeta(req));
    res.status(201).json(result);
  }

  static async login(req: Request, res: Response): Promise<void> {
    const input = req.body as LoginInput;
    const result = await AuthService.login(input, getMeta(req));
    res.status(200).json(result);
  }

  static async signup(_req: Request, _res: Response): Promise<void> {
    await AuthService.signup();
  }

  static async refresh(req: Request, res: Response): Promise<void> {
    const input = req.body as RefreshTokenInput;
    const result = await AuthService.refresh(input.refresh);
    res.status(200).json(result);
  }

  static async logout(req: Request, res: Response): Promise<void> {
    const result = await AuthService.logout(req.auth!, getMeta(req));
    res.status(200).json(result);
  }

  static async logoutAll(req: Request, res: Response): Promise<void> {
    const result = await AuthService.logoutAllDevices(req.auth!, getMeta(req));
    res.status(200).json(result);
  }

  static async me(req: Request, res: Response): Promise<void> {
    const result = await AuthService.getMe(req.auth!);
    res.status(200).json(result);
  }

  static async changePassword(req: Request, res: Response): Promise<void> {
    const input = req.body as ChangePasswordInput;
    const result = await AuthService.changePassword(req.auth!, input, getMeta(req));
    res.status(200).json(result);
  }

  static async forgotPassword(req: Request, res: Response): Promise<void> {
    const input = req.body as ForgotPasswordInput;
    const result = await AuthService.forgotPassword(input, getMeta(req));
    res.status(200).json(result);
  }

  static async resetPassword(req: Request, res: Response): Promise<void> {
    const input = req.body as ResetPasswordInput;
    const result = await AuthService.resetPassword(input, getMeta(req));
    res.status(200).json(result);
  }

  static async setupTwoFactor(req: Request, res: Response): Promise<void> {
    const result = await AuthService.setupTwoFactor(req.auth!);
    res.status(200).json(result);
  }

  static async enableTwoFactor(req: Request, res: Response): Promise<void> {
    const input = req.body as VerifyTwoFactorInput;
    const result = await AuthService.enableTwoFactor(req.auth!, input.code);
    res.status(200).json(result);
  }

  static async disableTwoFactor(req: Request, res: Response): Promise<void> {
    const input = req.body as VerifyTwoFactorInput;
    const result = await AuthService.disableTwoFactor(req.auth!, input.code);
    res.status(200).json(result);
  }

  static async google(req: Request, res: Response): Promise<void> {
    const input = req.body as GoogleLoginInput;
    const result = await AuthService.googleLogin(input, getMeta(req));
    res.status(200).json(result);
  }
}
