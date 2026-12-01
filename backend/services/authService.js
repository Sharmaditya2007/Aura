const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const User = require('../models/User');
const cloudinary = require('../config/cloudinary');
const emailService = require('./emailService');
const notificationService = require('./notificationService');
const { BadRequestError, ConflictError, NotFoundError } = require('../middleware/errorHandler');

const JWT_SECRET = process.env.JWT_SECRET || '9a4f2c8d3b7a1e6f5c8b2d4e7a9c1f3b5e7d9a1c3e5b7d9a1c3e5b7d9a1c3e5b';
const baseUrl = (process.env.APP_BASE_URL || 'http://localhost:5173').trim().replace(/\/+$/, '');
const LOGIN_OTP_EXPIRY_MINUTES = 10;
const MAX_LOGIN_OTP_ATTEMPTS = 5;

function generateSixDigitOtp() {
  return crypto.randomInt(100000, 1000000).toString();
}

function hashOtp(otp) {
  return crypto.createHash('sha256').update(String(otp)).digest('hex');
}

function buildUserSummary(user) {
  return {
    id: user._id.toString(),
    fullName: user.fullName,
    email: user.email,
    role: user.role,
    status: user.status,
    profilePicture: user.profilePicture || null,
    createdAt: user.createdAt ? user.createdAt.toISOString() : null,
    lastLoginAt: user.lastLoginAt ? user.lastLoginAt.toISOString() : null
  };
}

function generateToken(user) {
  return jwt.sign(
    {
      sub: user._id.toString(),
      email: user.email,
      role: user.role
    },
    JWT_SECRET,
    { expiresIn: '24h' }
  );
}

async function register(request) {
  if (request.password !== request.confirmPassword) {
    throw new BadRequestError('Passwords do not match');
  }

  const email = (request.email || '').trim().toLowerCase();
  const fullName = (request.fullName || '').trim();

  if (!fullName || fullName.length < 2 || fullName.length > 100) {
    throw new BadRequestError('Full name must be between 2 and 100 characters');
  }

  if (!request.password || request.password.length < 6) {
    throw new BadRequestError('Password must be at least 6 characters');
  }

  const existingUser = await User.findOne({ email });
  let user;

  const otp = generateSixDigitOtp();
  const otpExpiresAt = new Date(Date.now() + LOGIN_OTP_EXPIRY_MINUTES * 60 * 1000);
  const hashedOtp = hashOtp(otp);

  if (existingUser) {
    if (existingUser.emailVerified) {
      throw new ConflictError('An account with this email address already exists');
    }
    existingUser.fullName = fullName;
    existingUser.password = await bcrypt.hash(request.password, 10);
    existingUser.emailVerified = false;
    existingUser.verificationOtp = hashedOtp;
    existingUser.verificationOtpExpiresAt = otpExpiresAt;
    existingUser.updatedAt = new Date();
    user = await existingUser.save();
  } else {
    const hashedPassword = await bcrypt.hash(request.password, 10);
    user = await User.create({
      fullName,
      email,
      password: hashedPassword,
      role: 'ROLE_USER',
      status: 'ACTIVE',
      emailVerified: false,
      verificationOtp: hashedOtp,
      verificationOtpExpiresAt: otpExpiresAt,
      lastLoginAt: null,
      createdAt: new Date(),
      updatedAt: new Date()
    });
  }

  if (process.env.MAIL_ENABLED !== 'true' && !process.env.BREVO_API_KEY && !process.env.RESEND_API_KEY) {
    console.log(`>>> REGISTRATION 6-DIGIT OTP FOR ${user.email}: ${otp} <<<`);
  }
  await emailService.sendRegistrationOtpEmail(user.email, user.fullName, otp, { throwOnError: true });

  return {
    token: null,
    type: 'Bearer',
    user: null,
    requiresVerification: true,
    email: user.email,
    expiresInMinutes: LOGIN_OTP_EXPIRY_MINUTES
  };
}

async function verifyOtp(request) {
  const email = (request.email || '').trim().toLowerCase();
  const otp = (request.otp || '').trim();

  if (!email || !/^\d{6}$/.test(otp)) {
    throw new BadRequestError('Please enter a valid 6-digit verification code');
  }

  const user = await User.findOne({ email });
  if (!user) {
    throw new BadRequestError('No registration found for this email address');
  }

  if (user.emailVerified) {
    throw new BadRequestError('Your email address is already verified. Please sign in.');
  }

  if (!user.verificationOtp || user.verificationOtp !== hashOtp(otp)) {
    throw new BadRequestError('Invalid 6-digit verification code');
  }

  if (!user.verificationOtpExpiresAt || user.verificationOtpExpiresAt < new Date()) {
    throw new BadRequestError('Verification code has expired. Please request a new code.');
  }

  user.emailVerified = true;
  user.verificationOtp = null;
  user.verificationOtpExpiresAt = null;
  user.lastLoginAt = new Date();
  user.updatedAt = new Date();
  await user.save();

  await notificationService.createNotification(
    user._id.toString(),
    'Welcome to AURA Finance',
    'Your email has been verified and your private financial ledger is active.',
    'SYSTEM'
  );

  await emailService.sendWelcomeEmail(user.email, user.fullName);

  const token = generateToken(user);
  return {
    token,
    type: 'Bearer',
    user: buildUserSummary(user),
    requiresVerification: false
  };
}

async function resendOtp(request) {
  const email = (request.email || '').trim().toLowerCase();
  const user = await User.findOne({ email });
  if (!user) {
    throw new BadRequestError('No account found with this email address');
  }

  if (user.emailVerified) {
    throw new BadRequestError('Your email address is already verified. Please sign in.');
  }

  const otp = generateSixDigitOtp();
  user.verificationOtp = hashOtp(otp);
  user.verificationOtpExpiresAt = new Date(Date.now() + LOGIN_OTP_EXPIRY_MINUTES * 60 * 1000);
  user.updatedAt = new Date();
  await user.save();

  if (process.env.MAIL_ENABLED !== 'true' && !process.env.BREVO_API_KEY && !process.env.RESEND_API_KEY) {
    console.log(`>>> RESENT REGISTRATION 6-DIGIT OTP FOR ${user.email}: ${otp} <<<`);
  }
  await emailService.sendRegistrationOtpEmail(user.email, user.fullName, otp, { throwOnError: true });
}

async function login(request) {
  const email = (request.email || '').trim().toLowerCase();
  const user = await User.findOne({ email });
  if (!user) {
    throw new BadRequestError('Invalid email or password');
  }

  const match = await bcrypt.compare(request.password || '', user.password);
  if (!match) {
    throw new BadRequestError('Invalid email or password');
  }

  if (user.status === 'SUSPENDED') {
    throw new BadRequestError('Your account is currently suspended. Please contact administrator support.');
  }

  if (user.emailVerified === false) {
    throw new BadRequestError('Please verify your email address using your registration OTP before signing in.');
  }

  const otp = generateSixDigitOtp();
  user.loginOtp = hashOtp(otp);
  user.loginOtpExpiresAt = new Date(Date.now() + LOGIN_OTP_EXPIRY_MINUTES * 60 * 1000);
  user.loginOtpAttempts = 0;
  user.updatedAt = new Date();
  await user.save();

  if (process.env.MAIL_ENABLED !== 'true' && !process.env.BREVO_API_KEY && !process.env.RESEND_API_KEY) {
    console.log(`>>> LOGIN 6-DIGIT OTP FOR ${user.email}: ${otp} <<<`);
  }
  await emailService.sendLoginOtpEmail(user.email, user.fullName, otp, { throwOnError: true });

  return {
    requiresOtp: true,
    email: user.email,
    expiresInMinutes: LOGIN_OTP_EXPIRY_MINUTES
  };
}

async function verifyLoginOtp(request) {
  const email = (request.email || '').trim().toLowerCase();
  const otp = (request.otp || '').trim();

  if (!email || !/^\d{6}$/.test(otp)) {
    throw new BadRequestError('Please enter a valid 6-digit login OTP');
  }

  const user = await User.findOne({ email });
  if (!user) {
    throw new BadRequestError('Invalid or expired login OTP');
  }

  if (user.status === 'SUSPENDED') {
    throw new BadRequestError('Your account is currently suspended. Please contact administrator support.');
  }

  if (user.emailVerified === false) {
    throw new BadRequestError('Please verify your email address using your registration OTP before signing in.');
  }

  if (!user.loginOtp || !user.loginOtpExpiresAt) {
    throw new BadRequestError('No active login OTP found. Please sign in again.');
  }

  if ((user.loginOtpAttempts || 0) >= MAX_LOGIN_OTP_ATTEMPTS) {
    user.loginOtp = null;
    user.loginOtpExpiresAt = null;
    user.loginOtpAttempts = 0;
    user.updatedAt = new Date();
    await user.save();
    throw new BadRequestError('Too many invalid OTP attempts. Please sign in again.');
  }

  if (user.loginOtpExpiresAt < new Date()) {
    throw new BadRequestError('Login OTP has expired. Please request a new code.');
  }

  if (hashOtp(otp) !== user.loginOtp) {
    user.loginOtpAttempts = (user.loginOtpAttempts || 0) + 1;
    user.updatedAt = new Date();
    await user.save();
    throw new BadRequestError('Invalid 6-digit login OTP');
  }

  user.loginOtp = null;
  user.loginOtpExpiresAt = null;
  user.loginOtpAttempts = 0;
  user.lastLoginAt = new Date();
  user.updatedAt = new Date();
  await user.save();

  const token = generateToken(user);
  return {
    token,
    type: 'Bearer',
    user: buildUserSummary(user),
    requiresOtp: false
  };
}

async function resendLoginOtp(request) {
  const email = (request.email || '').trim().toLowerCase();
  if (!email) {
    throw new BadRequestError('Email address is required');
  }

  const user = await User.findOne({ email });
  if (!user) {
    throw new BadRequestError('No account found with this email address');
  }

  if (user.status === 'SUSPENDED') {
    throw new BadRequestError('Your account is currently suspended. Please contact administrator support.');
  }

  if (user.emailVerified === false) {
    throw new BadRequestError('Please verify your email address using your registration OTP before signing in.');
  }

  if (!user.loginOtp) {
    throw new BadRequestError('Please sign in with your email and password first.');
  }

  const otp = generateSixDigitOtp();
  user.loginOtp = hashOtp(otp);
  user.loginOtpExpiresAt = new Date(Date.now() + LOGIN_OTP_EXPIRY_MINUTES * 60 * 1000);
  user.loginOtpAttempts = 0;
  user.updatedAt = new Date();
  await user.save();

  if (process.env.MAIL_ENABLED !== 'true' && !process.env.BREVO_API_KEY && !process.env.RESEND_API_KEY) {
    console.log(`>>> RESENT LOGIN 6-DIGIT OTP FOR ${user.email}: ${otp} <<<`);
  }
  await emailService.sendLoginOtpEmail(user.email, user.fullName, otp, { throwOnError: true });
}

async function forgotPassword(request) {
  const email = (request.email || '').trim().toLowerCase();
  const user = await User.findOne({ email });
  if (user) {
    const token = uuidv4();
    user.resetPasswordToken = token;
    const expiresAt = new Date();
    expiresAt.setHours(expiresAt.getHours() + 1);
    user.resetPasswordExpiresAt = expiresAt;
    await user.save();

    const resetLink = `${baseUrl}/reset-password?token=${token}`;
    emailService.sendPasswordResetEmail(user.email, user.fullName, resetLink);

    await notificationService.createNotification(
      user._id.toString(),
      'Password Reset Requested',
      'A password reset request was initiated for your account. If this was not you, please secure your account.',
      'SYSTEM'
    );
  }
}

async function resetPassword(request) {
  if (request.newPassword !== request.confirmPassword) {
    throw new BadRequestError('Passwords do not match');
  }

  if (!request.newPassword || request.newPassword.length < 6) {
    throw new BadRequestError('Password must be at least 6 characters');
  }

  const user = await User.findOne({ resetPasswordToken: request.token });
  if (!user) {
    throw new BadRequestError('Invalid or expired password reset token');
  }

  if (!user.resetPasswordExpiresAt || user.resetPasswordExpiresAt < new Date()) {
    throw new BadRequestError('Password reset token has expired. Please request a new one.');
  }

  user.password = await bcrypt.hash(request.newPassword, 10);
  user.resetPasswordToken = null;
  user.resetPasswordExpiresAt = null;
  user.updatedAt = new Date();
  await user.save();

  await notificationService.createNotification(
    user._id.toString(),
    'Password Successfully Updated',
    'Your account password was updated successfully. You can now use your new password to sign in.',
    'SYSTEM'
  );
}

async function changePassword(userId, request) {
  if (request.newPassword !== request.confirmPassword) {
    throw new BadRequestError('New passwords do not match');
  }

  if (!request.newPassword || request.newPassword.length < 6) {
    throw new BadRequestError('Password must be at least 6 characters');
  }

  const user = await User.findById(userId);
  if (!user) {
    throw new NotFoundError(`User not found with id: ${userId}`);
  }

  const match = await bcrypt.compare(request.currentPassword || '', user.password);
  if (!match) {
    throw new BadRequestError('Current password does not match');
  }

  user.password = await bcrypt.hash(request.newPassword, 10);
  user.updatedAt = new Date();
  await user.save();

  await notificationService.createNotification(
    user._id.toString(),
    'Password Changed',
    'Your account password was updated successfully via Account Settings.',
    'SYSTEM'
  );
}

async function getCurrentUser(userId) {
  const user = await User.findById(userId);
  if (!user) {
    throw new NotFoundError(`User not found with id: ${userId}`);
  }
  return buildUserSummary(user);
}

async function uploadProfilePicture(userId, file) {
  if (!file || !file.buffer) {
    throw new BadRequestError('Please provide an image file');
  }

  const user = await User.findById(userId);
  if (!user) {
    throw new NotFoundError(`User not found with id: ${userId}`);
  }

  // Upload image buffer to Cloudinary
  const uploadResult = await new Promise((resolve, reject) => {
    const uploadStream = cloudinary.uploader.upload_stream(
      {
        folder: 'aura_finance/profile_pictures',
        resource_type: 'image',
        transformation: [
          { width: 400, height: 400, crop: 'fill', gravity: 'face' }
        ]
      },
      (error, result) => {
        if (error) return reject(error);
        resolve(result);
      }
    );
    uploadStream.end(file.buffer);
  });

  // Remove previous image from Cloudinary if one was already stored
  if (user.profilePicturePublicId) {
    try {
      await cloudinary.uploader.destroy(user.profilePicturePublicId);
    } catch (destroyErr) {
      console.warn('Could not remove previous Cloudinary image:', destroyErr.message);
    }
  }

  user.profilePicture = uploadResult.secure_url;
  user.profilePicturePublicId = uploadResult.public_id;
  user.updatedAt = new Date();
  await user.save();

  return buildUserSummary(user);
}

async function removeProfilePicture(userId) {
  const user = await User.findById(userId);
  if (!user) {
    throw new NotFoundError(`User not found with id: ${userId}`);
  }

  if (user.profilePicturePublicId) {
    try {
      await cloudinary.uploader.destroy(user.profilePicturePublicId);
    } catch (destroyErr) {
      console.warn('Could not remove Cloudinary image on delete:', destroyErr.message);
    }
  }

  user.profilePicture = null;
  user.profilePicturePublicId = null;
  user.updatedAt = new Date();
  await user.save();

  return buildUserSummary(user);
}

module.exports = {
  register,
  verifyOtp,
  resendOtp,
  login,
  verifyLoginOtp,
  resendLoginOtp,
  forgotPassword,
  resetPassword,
  changePassword,
  getCurrentUser,
  uploadProfilePicture,
  removeProfilePicture,
  buildUserSummary
};
