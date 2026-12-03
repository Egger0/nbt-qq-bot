export interface ProMatchScreenshotBrowser {
  quickAction(
    action: 'screenshot',
    options: {
      html: string
      viewport: { width: number; height: number; deviceScaleFactor: number }
      screenshotOptions: { fullPage: boolean }
      gotoOptions: { waitUntil: 'networkidle0'; timeout: number }
    },
  ): Promise<Response>
}
