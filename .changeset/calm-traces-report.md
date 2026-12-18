---
"@semestra/web": patch
---

<!-- area: self-hosting -->
<!-- en -->
Improved error reporting: with a Sentry project configured, failed background jobs and page errors are reported without personal data. Request timings are only sent when you set a sample rate.
<!-- zh -->
优化错误上报：配置了 Sentry 项目后，后台任务失败和页面错误会上报，且不含个人数据；只有设置了采样率才会上报请求耗时。
