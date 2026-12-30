module.exports = {
  root: true,
  extends: [
    'airbnb-base',
    'plugin:json/recommended',
    'plugin:xwalk/recommended',
  ],
  env: {
    browser: true,
  },
  parser: '@babel/eslint-parser',
  parserOptions: {
    allowImportExportEverywhere: true,
    sourceType: 'module',
    requireConfigFile: false,
  },
  rules: {
    'import/extensions': ['error', { js: 'always' }], // require js file extensions in imports
    'linebreak-style': ['error', 'unix'], // enforce unix linebreaks
    'no-param-reassign': [2, { props: false }], // allow modifying properties of param
    'xwalk/max-cells': ['error', {
      '*': 4,
      // section properties render as key/value section metadata, not block cells
      section: 6,
      // lead form fields: label, type, options, required, half width
      'lead-form-field': 5,
      // lead form: heading, disclaimer, note, button label, category forms
      'lead-form': 5,
      // CIC campaign: variant, heading, disclaimer, note, button label, captcha label
      'cic-campaign': 6,
      // CIC campaign fields: label, type, options, required, half width
      'cic-campaign-field': 5,
      // GST form fields: label, type, options, required, shown for
      'gst-form-field': 5,
      // service request: heading, button label, sheet, login subjects, login text, login link,
      // success text, error message, login icon
      'service-request': 11,
      // service request fields: label, type, options, required, half width, empty / invalid message
      'service-request-field': 7,
      // hero: heading, options, submit link, link text, category forms
      'hero-loan': 5,
      // EMI calculator loan type: title, amount, rate, tenure, image, form link
      'emi-loan-type': 6,
      // feature card: image, text, card type, number, mobile image
      'feature-card': 5,
      // offer: image, text, disclaimer, style, mobile image
      offer: 5,
      // feature banner item: image, mobile image, text, style, tablet image
      'feature-banner-item': 5,
      // requirement: tab, icon, title, text, hover icon
      requirement: 5,
      // link list: classes, side, intro, note, read all label, read less label
      'link-list': 6,
      // product tab: label, image, products, mobile image, transition videos to the 3 other tabs
      'product-tab': 7,
      // service link: link, image, tile style, icon, text below title
      'service-link': 5,
    }],
  },
};
