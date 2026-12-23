/** The same finite vocabulary is used by workers, persisted outcomes, and UI. */
export const TYPED_WORKFLOW_ERROR_CODES = [
  "captcha-provider-rejected",
  "cancelled",
  "source-integrity-failed",
  "source-validation-failed",
  "source-access-challenged",
  "source-unavailable",
  "browser-runtime-config-failed",
  "verification-configuration-failed",
  "authentication-timeout",
  "authentication-dialog-interrupted",
  "authentication-failed",
  "verification-failed",
  "device-registration-required",
  "browser-download-required",
  "provider-protocol-outdated",
  "external-prerequisite-unavailable",
  "source-collection-failed",
  "canonical-commit-failed",
  "canonical-reset-required",
  "commit-outcome-unknown",
  "collection-scope-changed",
  "workflow-failed",
] as const;

export type TypedWorkflowErrorCode = typeof TYPED_WORKFLOW_ERROR_CODES[number];

/** A failure whose Failure code is already known where it is thrown. */
export class FailureCodeError extends Error {
  readonly errorCode: TypedWorkflowErrorCode;

  constructor(errorCode: TypedWorkflowErrorCode, message = "The workflow stopped with a typed failure.") {
    super(message);
    this.name = "FailureCodeError";
    this.errorCode = errorCode;
  }
}

export type UserAction =
  | "register-device"
  | "download-browser"
  | "check-sign-in-details"
  | "check-verification-settings"
  | "update-app"
  | "delete-financial-data";

export const WORKFLOW_FAILURE_USER_ACTIONS = {
  "captcha-provider-rejected": null,
  cancelled: null,
  "source-integrity-failed": null,
  "source-validation-failed": null,
  "source-access-challenged": null,
  "source-unavailable": null,
  "browser-runtime-config-failed": null,
  "verification-configuration-failed": "check-verification-settings",
  "authentication-timeout": null,
  "authentication-dialog-interrupted": null,
  "authentication-failed": "check-sign-in-details",
  "verification-failed": null,
  "device-registration-required": "register-device",
  "browser-download-required": "download-browser",
  "provider-protocol-outdated": "update-app",
  "external-prerequisite-unavailable": null,
  "source-collection-failed": null,
  "canonical-commit-failed": null,
  "canonical-reset-required": "delete-financial-data",
  "commit-outcome-unknown": null,
  "collection-scope-changed": null,
  "workflow-failed": null,
} as const satisfies Record<TypedWorkflowErrorCode, UserAction | null>;

/**
 * Whether a product failing with this code stops its Product collection run.
 * Only a failure confined to the product's own source data lets the run go on (ADR 0068).
 */
export const WORKFLOW_FAILURE_ENDS_RUN = {
  "captcha-provider-rejected": true,
  cancelled: true,
  "source-integrity-failed": false,
  "source-validation-failed": false,
  "source-access-challenged": true,
  "source-unavailable": true,
  "browser-runtime-config-failed": true,
  "verification-configuration-failed": true,
  "authentication-timeout": true,
  "authentication-dialog-interrupted": true,
  "authentication-failed": true,
  "verification-failed": true,
  "device-registration-required": true,
  "browser-download-required": true,
  "provider-protocol-outdated": true,
  "external-prerequisite-unavailable": true,
  "source-collection-failed": false,
  "canonical-commit-failed": true,
  "canonical-reset-required": true,
  "commit-outcome-unknown": true,
  "collection-scope-changed": true,
  "workflow-failed": true,
} as const satisfies Record<TypedWorkflowErrorCode, boolean>;

export function userActionForFailure(code: string | null | undefined): UserAction | null {
  if (code == null || !Object.hasOwn(WORKFLOW_FAILURE_USER_ACTIONS, code)) return null;
  return WORKFLOW_FAILURE_USER_ACTIONS[code as TypedWorkflowErrorCode];
}

const userActionMessages: Record<UserAction, Readonly<{ zh: string; en: string }>> = {
  "register-device": {
    zh: "這個來源不再信任這台裝置。請到登入設定重新註冊裝置。",
    en: "This source no longer trusts this device. Register the device again in sign-in settings.",
  },
  "download-browser": {
    zh: "同步這個來源要先下載瀏覽器。請到登入設定下載，再同步一次。",
    en: "This source needs a browser downloaded first. Download it in sign-in settings, then sync again.",
  },
  "check-sign-in-details": {
    zh: "登入沒有成功。請到登入設定確認帳號密碼，並確認帳戶沒有被鎖定。",
    en: "Sign-in did not succeed. Check the sign-in details in sign-in settings and make sure the account is not locked.",
  },
  "check-verification-settings": {
    zh: "驗證設定尚未完成或需要重新授權。請到登入設定檢查驗證設定。",
    en: "Verification is not set up or needs authorization again. Check the verification settings in sign-in settings.",
  },
  "update-app": {
    zh: "來源服務的介面已變更。請更新 OctopusBeak 後再同步。",
    en: "The source service changed its interface. Update OctopusBeak, then sync again.",
  },
  "delete-financial-data": {
    zh: "資料格式已更新，這個來源要等刪除所有收集的財務資料後才能再同步。請到設定的「重置帳本」刪除「金融機構的財務資料」。",
    en: "The data format was updated, so this source cannot sync until all collected financial data is deleted. In Settings, choose Reset ledger and delete financial data from financial institutions.",
  },
};

export function userActionMessage(action: UserAction, locale: string): string {
  const message = userActionMessages[action];
  return locale === "zh-TW" ? message.zh : message.en;
}

/** Every Failure code decides its explanation; `null` means the code alone is shown. */
const explanations = {
  "captcha-provider-rejected": null,
  cancelled: null,
  "source-integrity-failed": null,
  "source-access-challenged": {
    zh: "來源網站以安全驗證或 HTTP 403 阻擋登入，未取得登入表單。請確認網站可正常開啟後再重試。",
    en: "The provider blocked sign-in with a security challenge or HTTP 403. The login form was unavailable; check the site before retrying.",
  },
  "source-unavailable": {
    zh: "來源網站未提供可用的登入表單（系統忙碌或空白回應）。請稍後重試。",
    en: "The provider did not return a usable login form (busy or blank response). Try again later.",
  },
  "verification-configuration-failed": null,
  "canonical-commit-failed": null,
  "commit-outcome-unknown": null,
  "authentication-timeout": {
    zh: "登入步驟等待逾時，尚未確認登入成功。",
    en: "A sign-in step timed out before successful authentication was confirmed.",
  },
  "authentication-dialog-interrupted": {
    zh: "登入途中出現銀行對話框，流程已停止；尚未確認它是可重試的驗證碼拒絕。",
    en: "A bank dialog interrupted sign-in. It was not confirmed as a retryable CAPTCHA rejection.",
  },
  "authentication-failed": {
    zh: "登入階段的執行失敗，詳細原因尚未確認。",
    en: "Execution failed during sign-in. The specific cause has not been established.",
  },
  "verification-failed": {
    zh: "驗證步驟未成功完成，這次同步已停止。",
    en: "The verification step did not complete successfully, so this run stopped.",
  },
  "browser-runtime-config-failed": {
    zh: "內建瀏覽器無法啟動，或無法完成這次同步所需的設定，同步已停止。這不是登入資料或來源服務的問題。",
    en: "The built-in browser did not start, or could not be set up the way this sync requires, so the run stopped. This is not a problem with your sign-in details or the source service.",
  },
  "device-registration-required": {
    zh: "這個來源尚未信任或不再信任這台裝置，因此需要驗證碼。請到登入設定註冊這台裝置，再執行同步。",
    en: "This source does not trust this device, or no longer does, so it asked for a code. Register this device in sign-in settings, then run the sync.",
  },
  "browser-download-required": {
    zh: "這個來源需要完整版瀏覽器才能登入，這台電腦還沒有下載，所以同步沒有開始。請下載後再同步。",
    en: "This source needs the full browser to sign in, and this computer does not have it yet, so the sync did not start. Download it, then sync again.",
  },
  "provider-protocol-outdated": {
    zh: "來源服務的 App 介面已變更，需要更新 OctopusBeak 才能繼續同步。",
    en: "The source service's App interface changed. Update OctopusBeak to sync again.",
  },
  "external-prerequisite-unavailable": {
    zh: "這個來源需要的電腦元件尚未安裝或無法使用，同步已停止。請依提醒安裝官方元件後重新執行。",
    en: "A component this source needs on this computer is missing or unusable, so the run stopped. Install the official component as the notice describes, then run it again.",
  },
  "source-collection-failed": {
    zh: "來源資料收集失敗，未完成這次來源的資料驗證。",
    en: "Source collection failed before validation of this collection completed.",
  },
  "source-validation-failed": {
    zh: "來源回傳的資料格式與預期不符，這部分沒有匯入。需要更新 OctopusBeak 才能讀取。",
    en: "The source returned data in a shape OctopusBeak does not expect, so this part was not imported. OctopusBeak needs an update to read it.",
  },
  "canonical-reset-required": {
    zh: "信用卡資料的格式已更新，舊格式的資料還在，所以這個來源的新資料沒有寫入。請到設定的「重置帳本」刪除「金融機構的財務資料」後再同步。",
    en: "The credit-card data format was updated and data in the old format remains, so this source's new data was not saved. In Settings, choose Reset ledger and delete financial data from financial institutions, then sync again.",
  },
  "collection-scope-changed": {
    zh: "同步進行中，這個來源的勾選項目、啟用狀態或登入身分已變更，之後的資料沒有寫入。變更前已完成的部分仍保留。請重新執行同步。",
    en: "This source's selected statements, enabled state, or sign-in identity changed during the sync, so later data was not saved. Parts saved before the change are kept. Run the sync again.",
  },
  "workflow-failed": {
    zh: "執行失敗，現有紀錄不足以判定詳細原因。",
    en: "Execution failed; the available record does not establish the specific cause.",
  },
} as const satisfies Record<TypedWorkflowErrorCode, Readonly<{ zh: string; en: string }> | null>;

/** Shorter words for a table cell, where the full explanation would not fit. */
const shortExplanations: Partial<Record<TypedWorkflowErrorCode, Readonly<{ zh: string; en: string }>>> = {
  "source-access-challenged": { zh: "網站安全驗證阻擋登入", en: "Site verification blocked sign-in" },
  "source-unavailable": { zh: "來源網站登入頁不可用", en: "Provider login unavailable" },
};

/** A Failure code's short words, falling back to its full explanation. */
export function workflowFailureShortExplanation(code: string, locale: string): string | null {
  const short = Object.hasOwn(shortExplanations, code) ? shortExplanations[code as TypedWorkflowErrorCode] : undefined;
  if (short) return locale === "zh-TW" ? short.zh : short.en;
  return workflowFailureExplanation(code, locale);
}

export function workflowFailureExplanation(code: string, locale: string): string | null {
  if (!Object.hasOwn(explanations, code)) return null;
  const explanation: Readonly<{ zh: string; en: string }> | null = explanations[code as TypedWorkflowErrorCode];
  return explanation ? locale === "zh-TW" ? explanation.zh : explanation.en : null;
}
