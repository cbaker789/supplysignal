// Twilio owns the code. Only a verification SID is stored in SQLite.
export function twilioVerify(env, sendRequest = fetch) {
  const { TWILIO_ACCOUNT_SID: account, TWILIO_AUTH_TOKEN: token, TWILIO_VERIFY_SERVICE_SID: service } = env;
  if (!/^AC[a-f0-9]{32}$/i.test(account) || !token || !/^VA[a-f0-9]{32}$/i.test(service)) return null;
  async function post(resource, fields) {
    const response = await sendRequest('https://verify.twilio.com/v2/Services/' + service + '/' + resource, {
      method:'POST', redirect:'error', signal:AbortSignal.timeout(12000),
      headers:{ Authorization:'Basic ' + Buffer.from(account + ':' + token).toString('base64') },
      body:new URLSearchParams(fields)
    });
    if (resource === 'VerificationCheck' && response.status === 404) return null;
    if (!response.ok) throw new Error('Twilio Verify failed');
    return response.json();
  }
  return {
    mode:'twilio',
    async send(phone) {
      const result = await post('Verifications',{To:phone,Channel:'sms'});
      if (result.status !== 'pending' || !result.sid || result.to !== phone) throw new Error('SMS unavailable');
      return result.sid;
    },
    async check(row, code) {
      const result = await post('VerificationCheck',{VerificationSid:row.verifier,Code:code});
      return result?.status === 'approved' && result.sid === row.verifier && result.to === row.phone;
    }
  };
}
