/** YuanTa Bank renders its signed-out and signed-in pages, the CAPTCHA included, in this frame. */
export const YUANTA_BANK_MAIN_FRAME_NAME = "main";

export const YUANTA_BANK_CAPTCHA_IMAGE_SELECTOR = 'img[src*="GOTP"]:visible';

/** Every calibration capture was this size, and the ddddocr threshold was set on them. */
export const YUANTA_BANK_CAPTCHA_NATURAL_WIDTH = 180;
export const YUANTA_BANK_CAPTCHA_NATURAL_HEIGHT = 50;

export const YUANTA_BANK_CAPTCHA_INPUT_SEMANTIC_ID = "yuanta-bank.login.captcha-input";
export const YUANTA_BANK_CAPTCHA_IMAGE_SEMANTIC_ID = "yuanta-bank.login.captcha-image";
