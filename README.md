![OctopusBeak 橫幅](docs/assets/octopusbeak-readme-banner.webp)

# OctopusBeak

[English](README.en.md)

把散落在銀行、證券帳戶和電子發票裡的資料收回自己的 Mac。OctopusBeak 會開啟金融服務網站、下載對帳單、整理成本機帳本，讓你在同一處查看資產、負債、支出，以及所有帳戶的收支。

## 下載與安裝

目前只提供 **macOS Apple Silicon（arm64）** 版本。Windows、Linux 與 Intel Mac 尚未支援。

[下載最新版 OctopusBeak](https://github.com/WangWilly/OctopusBeak/releases/latest)

1. 從最新版本頁面下載 DMG。
2. 開啟 DMG，將 OctopusBeak 拖進「應用程式」。
3. 從「應用程式」啟動 OctopusBeak。

建議使用 DMG 安裝。也提供 ZIP，並附上 `SHA256SUMS.txt` 供你核對檔案。

## 你可以用它做什麼

### 把資產與負債放在同一張總覽

總覽會整理匯入的銀行存款、外幣、基金、證券、加密資產與貸款。快照歷史保留每天的變化，也能看出資產配置和負債曝險。

![OctopusBeak 總覽](site/assets/screens/overview.webp)

### 查看資產變化與帳戶明細

資產頁依銀行、基金、券商、加密資產與外幣分組。你可以查看餘額趨勢，再往下查交易或持倉；帳戶的歷史與對帳單圖表可以互動縮放。沒有來源可以收集的資產，例如現金、房屋、保險、車輛與勞退個人專戶，可以手動新增，並註明估值依據；手動資產會計入淨資產，並標示為「手動」。

![OctopusBeak 資產頁](site/assets/screens/assets.webp)

### 掌握信用卡與貸款

負債頁列出信用卡與貸款的餘額趨勢、近期應繳款項與信用卡使用率。你可以依信用卡或貸款篩選，再查看單一帳戶的交易、歷史與對帳單。

![OctopusBeak 負債頁](site/assets/screens/liabilities.webp)

### 整理電子發票與帳戶支出

消費頁把電子發票和帳戶支出放在一起，依月份與類別統計。發票品項可以逐筆查看，也能自行修正分類；「整理分類」會列出近 12 個月還沒分類的消費，可以依商家分組，一次套用到多筆。同一筆消費的發票與付款紀錄可以在「帳目合併」中合併，合併後只計算一次。

![OctopusBeak 消費頁](site/assets/screens/spending.webp)

### 用收支流水看所有帳戶的收支

收支流水把所有帳戶在一段期間內的進出放在同一頁：流入減掉流出，就是這段期間留下來的錢，並依類別拆開。在自己帳戶之間搬錢不算收支：兩邊的交易類型都顯示是轉帳時會自動配對；其他一出一入金額相符、相隔 3 天內的轉帳，以及換匯和 3 天內另一個幣別的交易，會列為待確認讓你確認。也可以從單筆交易手動配對，App 會列出可能的另一筆；配錯可以解除。帳戶淨變動列出每個帳戶在這段期間增減多少，點選後可以篩選流水。每日流水可以搜尋，也能修改單筆交易的分類、拆帳、備註與標籤，並匯出 CSV。

![OctopusBeak 收支流水](site/assets/screens/cash-flow.webp)

### 從桌面程式收集資料

自動化頁面集中管理資料來源、登入資料、與執行紀錄。每個來源可以個別啟用，並選擇要收集的對帳單類型。開啟「每日排程收集」後，App 開著時會在指定時間同步所有已啟用的來源，每次同步完會發送一則通知，說明同步結果與需要你處理的來源；手動同步則在你不在 App 畫面時通知。外幣與加密資產匯率每天自動更新一次。

![OctopusBeak 登入資料設定](site/assets/screens/credentials.webp)

## 第一次使用

1. 開啟 OctopusBeak，在歡迎畫面選擇語言與是否開始設定。
2. 選擇一個資料來源，填入登入資料和要收集的對帳單類型。
3. 執行資料收集。網站要求的 CAPTCHA 由 App 在本機自動辨識。部分來源需要額外準備：
   - 國泰世華需要完整版瀏覽器才能登入，App 沒有內附。第一次同步或註冊裝置時，登入設定會請你下載。
   - 國泰世華與集保e手掌握：第一次同步前，請先在登入設定中完成一次裝置註冊。集保一次只信任一台裝置，每次同步都會登出集保手機 App；若你重新登入手機 App，下次同步前需要再註冊一次。
   - 元大證券：請先依登入設定的說明安裝元大官方的 ServiSign 安全元件。
4. App 驗證來源完整性後，直接將可接受的資料寫入本機資料庫。
5. 回到總覽查看結果。

程式會記住初始設定的進度。中途關閉也沒關係，下次開啟可以接著做；日後也能從設定重新開始。

## 支援的資料來源

| 資料來源 | 可收集資料 |
| --- | --- |
| 台北富邦銀行（Fubon） | 台幣存款、信用卡、貸款 |
| 玉山銀行（ESun） | 信用卡 |
| 元大銀行（Yuanta） | 台幣存款、外幣、貸款、信用卡、基金 |
| 元大證券（Yuanta Trade） | 持倉與交易紀錄 |
| 國泰世華銀行（Cathay） | 台幣存款、外幣 |
| 華南銀行（HNCB） | 台幣存款 |
| 中國信託銀行（CTBC） | 台幣存款 |
| 中華郵政（Post Office） | 台幣存款 |
| 永豐銀行（SinoPac） | 台幣存款、外幣 |
| LINE Bank | 台幣存款、外幣 |
| 電子發票（E-Invoice） | 發票與消費品項 |
| MAX / MaiCoin | 加密資產餘額與交易紀錄 |
| 幣安（Binance） | 現貨與資金錢包餘額、充提與劃轉紀錄、持有資產的成交紀錄 |
| 集保e手掌握（TDCC e-Passbook） | 證券、基金、交割帳戶 |

外幣交易明細目前支援永豐、元大、國泰世華與 LINE Bank。

### 預覽來源

在設定中開啟「預覽測試功能」後，可以連接下列尚未以實際帳戶驗證的來源。這是實驗性功能。

| 資料來源 | 可收集資料 |
| --- | --- |
| 將來銀行（Next Bank） | 存款、定存 |
| 新光銀行（Shin Kong Bank） | 存款、定存、信用卡 |
| 樂天國際銀行（Rakuten） | 存款、貸款 |
| 兆豐銀行（Mega Bank） | 存款、信用卡、貸款 |
| 台新銀行（Taishin） | 存款、信用卡 |
| 王道銀行（O-Bank） | 存款、定存 |
| 第一銀行（First Bank） | 存款、定存、信用卡 |
| 凱基銀行（KGI Bank） | 存款 |
| 遠東商銀（Far Eastern International Bank） | 存款 |
| 聯邦銀行 New New Bank（Union Bank） | 存款、貸款 |
| 中國信託銀行（CTBC） | 信用卡、外幣 |
| 國泰世華銀行（Cathay） | 信用卡、定存、貸款，隨既有來源登入一併收集 |
| 華南銀行（HNCB） | 信用卡，隨既有來源登入一併收集 |
| 永豐銀行（SinoPac） | 信用卡、貸款，隨既有來源登入一併收集 |
| 玉山銀行（ESun） | 存款，隨既有來源登入一併收集 |
| 台北富邦銀行（Fubon） | 外幣，隨既有來源登入一併收集 |

預覽資料與已驗證的資料分開保存。預覽餘額會計入資產、負債與淨資產，並加上預覽標示；預覽交易只顯示在該帳戶的明細，不列入消費與分類。關閉預覽測試功能會隱藏預覽來源與其資料，但資料仍會保留，你可以在設定的「重置帳本」刪除預覽資料。

## 資料留在你的裝置

帳務資料、自動化設定與執行摘要都存放在本機資料庫。App 在記憶體中處理來源內容，不另外保存來源下載檔、產生的 CSV／JSON 或原始日誌；結構化執行事件保留 30 天。帳本變大時，可以在設定中「清理應用資料」壓縮帳本、釋放磁碟空間，帳戶、交易與設定不會改變；也可以選擇保留清理前的備份 60 天。登入資料也只存在你的 Mac，並由 Electron `safeStorage` 加密；如果系統無法安全加密，OctopusBeak 會停止啟動，不會把密碼寫成明文。

CAPTCHA、OTP、工作階段 Cookie 與其他驗證資訊不會交給模型處理。CAPTCHA 由裝置上的辨識程式在本機解答，語音 CAPTCHA 也在本機進行語音辨識；無法自動完成的驗證會讓該次收集失敗並顯示原因。

預覽來源執行失敗時，你可以在執行紀錄中「分享結構報告」，協助改善該來源。報告只描述回應的欄位結構，不含帳號、姓名、金額、日期或其他內容。你檢視完整報告後，自行貼到預先開好的公開 GitHub issue；App 本身不會傳送任何資料。

### 匿名使用統計（預設關閉）

App 會跳出視窗詢問你一次是否開啟「使用統計」，預設不開啟；之後也可以在設定中變更。只有在你開啟後，App 才會每天傳送一次匿名回報，內容只有 App 版本、macOS 版本（只到次版本）、macOS 語言（中文或英文），第一次開啟 App 的週次，以及前一週內各資料來源失敗的次數、錯誤代碼與失敗階段，用來統計有多少人持續使用、哪些來源出了問題。回報不含任何帳務資料、登入資料或執行結果，也沒有裝置識別碼；伺服器只保存每日加總後的數字，保留兩年，不保存單筆回報或 IP 位址。接收端 Cloudflare 和任何網站一樣看得到連線的網路位址。你可以在設定中查看下一次回報的完整內容，並隨時關閉。

### 回報錯誤（由你決定是否送出）

執行失敗時，執行紀錄裡的錯誤旁有「回報這個錯誤」按鈕。按下後會先顯示將送出的完整內容，只有在你按下「送出」後才會傳送。內容包含資料來源、錯誤代碼、失敗階段、App 與 macOS 版本，以及錯誤發生在 App 程式碼哪個位置的技術紀錄；不含登入資料、帳號、金額、交易，也不含銀行網站回傳的錯誤訊息。你可以選擇加上說明和 email，說明中連續六位以上的數字會在送出前自動遮蔽。回報保留一年，只有開發者看得到。

### 更新檢查（預設開啟）

正式版 App 會在啟動後與每 6 小時向 GitHub 查詢是否有新版本。有新版本時，側邊欄會出現「下載更新」；約 430 MB 的下載只在你按下後才開始，或在設定中開啟「自動下載更新」後自動開始。側邊欄會顯示下載進度，準備好後顯示「重新啟動以更新」；重新啟動或結束 App 時才會安裝，不會自己重新啟動。查詢與下載都直接連到 GitHub，不經過我們的伺服器，也不帶任何資料或識別碼；GitHub 和任何下載一樣看得到連線的網路位址，以及這台 Mac 正在使用 OctopusBeak。你可以在設定中關閉更新檢查，或手動檢查。App 需要放在「應用程式」資料夾才能更新。

### 瀏覽器下載（只在你同意後）

國泰世華的網站需要完整版瀏覽器才能登入，App 沒有內附。你在登入設定按下「下載瀏覽器」後，App 才會從 Google 下載 Chrome for Testing（187 MB，解壓縮後約 372 MB），核對檔案大小與校驗碼後存放在這台 Mac，只供 OctopusBeak 使用。每天的自動同步不會自行下載。App 更新後若改用新版瀏覽器，會再請你下載一次。這個下載不帶任何資料或識別碼；Google 和任何下載一樣看得到連線的網路位址。這個瀏覽器在同步國泰世華或註冊裝置時，也會自行連線 Google（例如校時），這些連線不是 OctopusBeak 發出的。

## 開發者資訊

<details>
<summary>從原始碼執行</summary>

專案文件的權威來源與維護方式請見[文件索引](docs/README.md)。

```bash
npm install
npm run typecheck
npm run desktop:dev
```

桌面介面僅支援 Electron，並從 `#/overview` 載入靜態渲染器。

開發啟動器會監督該次 Electron 程序群組；關閉、外接磁碟失聯與錄影後清理方式請見[桌面開發生命週期](docs/runbooks/desktop-development.md)。

建立未簽署的本機應用程式：

```bash
npm run desktop:package
open out/OctopusBeak-darwin-arm64/OctopusBeak.app
```

簽署與公證流程請參閱[桌面版發行文件](docs/desktop-release.md)。

</details>

<details>
<summary>CLI 與本機帳本</summary>

正式工作流程由桌面 App 啟動。開發 typed workflow 時，使用專案 CLI 與測試 fixture：

```bash
npm run workflow:dev -- help
npm run workflow:dev -- list
npm run workflow:dev -- fixture
```

新增與測試 workflow 的步驟請參閱[開發指引](docs/agents/workflow-development.md)。正式的銀行、發票與同步工作請從桌面 App 的自動化介面執行。

開發版與安裝版都把金融資料存在 `~/Library/Application Support/OctopusBeak/data/pglite/`。設定 `OCTOPUSBEAK_USER_DATA` 可改用其他資料目錄。

</details>

<details>
<summary>專案路徑與檢查指令</summary>

| 路徑 | 用途 |
| --- | --- |
| `src/workflows/` | 銀行與來源工作流程定義；正式工作由桌面 App 的 typed runtime 執行 |
| `src/ledger/` | 來源解析、PGlite 儲存與財務查詢 |
| `src/lib/overview/`、`src/lib/assets/` | 總覽與資產介面 |
| `src/lib/liabilities/` | 負債介面 |
| `src/lib/spending/` | 電子發票與消費介面 |
| `src/lib/automation/` | 自動化介面與伺服器端輔助程式 |
| `src/lib/preview-sources/` | 預覽來源工作流程與預覽資料讀寫 |
| `src/lib/settings/` | 設定介面 |
| `electron/` | Electron 主程序與執行環境輔助程式 |
| `~/Library/Application Support/OctopusBeak/` | App 執行資料，含 `data/pglite/` 本機帳本 |

提交變更前請執行：

```bash
npm run typecheck
npm run build
npm run privacy-check
npm run secrets-check
```

</details>
