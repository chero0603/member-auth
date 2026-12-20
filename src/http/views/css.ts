export const CSS = `
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;font-family:system-ui,-apple-system,"Hiragino Sans","Noto Sans JP",sans-serif;font-size:18px;line-height:1.7;color:#1a1a1a;background:#f6f6f4}
main{max-width:560px;margin:0 auto;padding:24px 20px 64px}
.app{margin:0 0 8px;color:#555;font-size:16px}
h1{font-size:26px;line-height:1.4;margin:0 0 16px}
h2{font-size:20px;margin:0 0 12px}
section{background:#fff;border-radius:12px;padding:20px;margin:24px 0}
a{color:#0b57d0}
form{margin:0}
.stack{display:flex;flex-direction:column;gap:16px;margin:24px 0}
.btn{display:flex;align-items:center;justify-content:center;width:100%;min-height:60px;padding:12px 20px;border:2px solid transparent;border-radius:12px;font-size:20px;font-weight:700;text-decoration:none;cursor:pointer;background:#1a1a1a;color:#fff;font-family:inherit}
.btn-line{background:#06C755;color:#fff}
.btn-google{background:#fff;color:#1f1f1f;border-color:#747775}
.btn-plain{background:#fff;color:#1a1a1a;border-color:#1a1a1a}
.btn:disabled{opacity:.55;cursor:default}
.resend-wait{margin:6px 0 0;text-align:center}
.btn-passkey{background:#0b57d0;color:#fff}
.btn-danger{background:#b3261e;color:#fff}
.btn-small{width:auto;min-height:48px;font-size:18px;padding:8px 16px;background:#fff;color:#1a1a1a;border-color:#1a1a1a;flex:none}
.btn-danger-outline{color:#b3261e;border-color:#b3261e}
label{font-weight:700}
input[type=email],input[type=text],input[type=tel]{width:100%;min-height:60px;font-size:20px;padding:12px 16px;border:2px solid #747775;border-radius:12px;font-family:inherit}
input.code{letter-spacing:.4em;font-size:28px;text-align:center}
select{min-height:48px;font-size:18px;padding:8px 12px;margin-left:8px;border:2px solid #747775;border-radius:12px;background:#fff;color:#1a1a1a;font-family:inherit}
.actions form{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.alert{padding:12px 16px;border-radius:12px;margin:16px 0}
.alert.error{background:#fce8e6;color:#8c1d18}
.alert.info{background:#e7f0fe;color:#0b3d91}
.alert.warn{background:#fff4e5;color:#5f3b00}
.alert ul{margin:0 0 8px;padding-left:20px}
.hint,.small,.sub{font-size:15px;color:#555}
.rows{list-style:none;margin:0 0 16px;padding:0}
.rows li{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 0;border-bottom:1px solid #e5e5e5}
.rows li>div{min-width:0;overflow-wrap:anywhere}
dd,.alert,p{overflow-wrap:anywhere}
.rows li:last-child{border-bottom:0}
.rows li.with-actions{display:block}
.actions{display:flex;flex-wrap:wrap;gap:8px}
.tag{display:inline-block;margin-left:8px;padding:0 8px;border-radius:999px;background:#e7f0fe;color:#0b3d91;font-size:14px}
dl{margin:0}dt{font-size:15px;color:#555}dd{margin:0 0 12px}
.help{margin:16px 0;font-size:16px}
.pair{display:flex;gap:12px}.pair>div{flex:1;min-width:0;display:flex;flex-direction:column;gap:8px}
.stack>p.hint,.stack>p.sub{margin:-8px 0 0}
.field{display:flex;flex-direction:column;gap:6px;min-width:0}
.verified-email dt{font-size:inherit;font-weight:700;color:inherit}
.verified-email dd{margin:0;padding:12px 16px;border-radius:12px;background:#e9edeb;font-size:20px}
.field .hint,.field .field-error{margin:0}
.field-help{margin:0;font-size:15px}
.callout{margin:0 0 12px;padding:12px 16px;border:1px solid #d6dbe1;border-radius:12px;background:#f3f6f9;font-size:15px}
.pair .field input{margin-top:auto}
.req{display:inline-block;margin-left:8px;padding:0 8px;border-radius:999px;background:#b3261e;color:#fff;font-size:13px;font-weight:700;vertical-align:middle}
.field-error{color:#b3261e;font-weight:700;font-size:16px}
.field-invalid input{border-color:#b3261e;border-width:3px}
.error-summary{border:3px solid #b3261e;border-radius:12px;padding:12px 16px;margin:16px 0;background:#fff}
.error-summary:focus{outline:3px solid #ffbf47}
.error-summary-title{margin:0 0 8px;font-weight:700;font-size:19px}
.error-summary ul{margin:0;padding-left:20px}
.error-summary a{color:#b3261e;font-weight:700}
.editor.stack,.editor h2,.editor p{margin:0}
.profile-row,.photo{display:flex;align-items:center;gap:14px;cursor:pointer}
.profile-row strong{flex:1;overflow-wrap:anywhere}
.profile-row .icon,.photo label{cursor:pointer;flex-shrink:0}
details[open] .profile-row{display:none}
#customer .customer-row{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px}
#customer dt.customer-row{margin-bottom:0}
.customer-row h2,#customer>dl:last-child dd:last-child{margin:0}
#customer .editor{margin-bottom:20px}
#customer,#public-profile{scroll-margin-top:96px}
.editor .counter{align-self:flex-end;margin-top:-12px}
.editor .pair .btn{font-size:16px;padding:8px 4px;min-height:48px}
.photo input[type=file]{max-width:100%}
.clear-choice{background:none;border:0;color:#0b57d0;min-height:44px;text-align:left;padding:0;font:inherit;cursor:pointer}
.photo.enhanced input[type=file]{position:absolute;width:1px;height:1px;clip-path:inset(50%)}
.choose-photo{color:#0b57d0;display:flex;align-items:center;min-height:44px;text-decoration:underline}
.photo:focus-within .choose-photo{outline:3px solid #ffbf47}
.editor .photo:has(input:checked) .icon{opacity:.3}
.icon{display:block;border-radius:50%;object-fit:cover;background:#dfe3e8}
.crop-area{width:100%;max-width:320px;aspect-ratio:1;border-radius:12px;background:#333;touch-action:none;cursor:grab;align-self:center}
.crop-area:focus{outline:3px solid #ffbf47}
.cropper input[type=range]{width:100%;min-height:44px}
.crop-result{display:flex;align-items:center;gap:12px;margin:0}
.crop-preview{width:96px;height:96px;border-radius:50%}
[hidden]{display:none!important}
`;
