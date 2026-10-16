// The password page BridgePay Business emails link to. Email apps won't open
// the app's own bridgepaymerchant:// links, so the email points here: this
// hands the token to the app, or sets the password straight away.
(function () {
  var params = new URLSearchParams(window.location.search);
  var token = params.get('token') || '';
  var invite = params.get('invite') === '1';
  var $ = function (id) { return document.getElementById(id); };

  if (invite) {
    $('title').textContent = 'Set your password';
    $('lead').textContent = 'You were added to an organisation on BridgePay Business. Choose a password to sign in.';
  }

  if (!/^[a-f0-9]{64}$/i.test(token)) {
    $('open-app').hidden = true;
    $('form-section').hidden = true;
    $('invalid').hidden = false;
    return;
  }

  var appLink = 'bridgepaymerchant://reset-password?token=' + encodeURIComponent(token) + (invite ? '&invite=1' : '');
  $('open-app-link').setAttribute('href', appLink);

  $('form').addEventListener('submit', function (event) {
    event.preventDefault();
    var password = $('password').value;
    var confirm = $('confirm').value;
    var error = $('error');
    error.hidden = true;

    if (!/^(?=.*[A-Za-z])(?=.*\d).{8,}$/.test(password)) {
      error.textContent = 'Use at least 8 characters, with letters and a number.';
      error.hidden = false;
      return;
    }
    if (password !== confirm) {
      error.textContent = 'The two passwords don’t match.';
      error.hidden = false;
      return;
    }

    var button = $('submit');
    button.disabled = true;
    button.textContent = 'Saving…';
    fetch('/api/v1/merchant/auth/reset-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: token, password: password }),
    })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (body) {
          if (!res.ok) throw new Error(body && body.message ? body.message : 'Something went wrong. Please try again.');
        });
      })
      .then(function () {
        $('open-app').hidden = true;
        $('form-section').hidden = true;
        $('done').hidden = false;
      })
      .catch(function (err) {
        error.textContent = /expired|invalid/i.test(err.message)
          ? 'This link has expired or was already used. Ask for a new one from the app (Sign in > Forgot password).'
          : err.message;
        error.hidden = false;
        button.disabled = false;
        button.textContent = 'Save password';
      });
  });
})();
