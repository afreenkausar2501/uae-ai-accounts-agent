import { Router } from 'express';
import { changeAdminPassword, changePasswordSchema, getAdminProfile, loginAdmin, loginSchema } from '../controllers/authController';
import { requireAdminAuth } from '../middleware/auth';
import { validateBody } from '../middleware/validate';

const router = Router();

router.post('/login', validateBody(loginSchema), (req, res, next) => {
  loginAdmin(req, res).catch(next);
});

router.get('/me', requireAdminAuth, (req, res, next) => {
  getAdminProfile(req, res).catch(next);
});

router.post('/change-password', requireAdminAuth, validateBody(changePasswordSchema), (req, res, next) => {
  changeAdminPassword(req, res).catch(next);
});

export default router;
