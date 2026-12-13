<?php

/**
 * SMSTunnel SMS provider for the Mobile Messaging feature.
 *
 * @author  NARBOWEB SRL <support@smstunnel.io>
 * @link    https://smstunnel.io
 * @license https://www.gnu.org/licenses/gpl-3.0.html GPL v3 or later
 */

namespace Piwik\Plugins\SMSTunnelProvider\SMSProvider;

use Exception;
use Piwik\Config;
use Piwik\Http;
use Piwik\Piwik;
use Piwik\Plugins\MobileMessaging\APIException;
use Piwik\Plugins\MobileMessaging\SMSProvider;

require_once PIWIK_INCLUDE_PATH . '/plugins/MobileMessaging/APIException.php';

/**
 * Sends the texts of Mobile Messaging through SMSTunnel (https://smstunnel.io): the user's own
 * Android phone sends them, from its own number.
 *
 * One request per text, and never a second try: after an error or a timeout the text is not sent
 * again, because SMSTunnel may already have accepted it.
 */
class SMSTunnel extends SMSProvider
{
    public const ID = 'SMSTunnel';

    public const DEFAULT_API_BASE_URL = 'https://smstunnel.io';
    public const SEND_PATH            = '/api/v1/sms/send';
    public const USAGE_PATH           = '/api/v1/account/usage';

    public const SOCKET_TIMEOUT = 15;

    /** SMSTunnel takes up to 1600 characters; 10 SMS parts stay under that in both alphabets. */
    public const MAXIMUM_CONCATENATED_SMS = 10;

    public function getId()
    {
        return self::ID;
    }

    public function getDescription()
    {
        $link = function ($url) {
            return '<a target="_blank" rel="noreferrer noopener" href="' . $url . '">';
        };

        return Piwik::translate('SMSTunnelProvider_Description', array($link('https://smstunnel.io'), '</a>'))
            . '<br/><ul>'
            . '<li>' . Piwik::translate(
                'SMSTunnelProvider_DescriptionStepApp',
                array($link('https://play.google.com/store/apps/details?id=io.smstunnel.app'), '</a>')
            ) . '</li>'
            . '<li>' . Piwik::translate(
                'SMSTunnelProvider_DescriptionStepKey',
                array($link('https://dashboard.smstunnel.io/apps'), '</a>')
            ) . '</li>'
            . '<li>' . Piwik::translate('SMSTunnelProvider_DescriptionStepPaste') . '</li>'
            . '</ul><br/>'
            . Piwik::translate('SMSTunnelProvider_DescriptionOffline')
            . '<br/><br/><em>' . Piwik::translate('SMSTunnelProvider_DescriptionNotAffiliated') . '</em>';
    }

    public function getCredentialFields()
    {
        return array(
            array(
                'type'  => 'text',
                'name'  => 'apiKey',
                'title' => 'MobileMessaging_Settings_APIKey',
            ),
        );
    }

    /**
     * Asks SMSTunnel for the account's usage, which only answers to a valid key. No text is sent.
     */
    public function verifyCredential($credentials)
    {
        $answer = $this->request($credentials, 'GET', self::USAGE_PATH);

        if ($answer['status'] === 401) {
            throw new APIException(Piwik::translate('SMSTunnelProvider_ErrorBadKey'));
        }

        // Any other answer (a key that may only send, a busy server) does not say the key is wrong.
        return true;
    }

    /**
     * $from is not used: the text goes out from the number of the phone that sends it.
     */
    public function sendSMS($credentials, $smsText, $phoneNumber, $from)
    {
        $smsText = self::truncate($smsText, self::MAXIMUM_CONCATENATED_SMS);

        $answer = $this->request($credentials, 'POST', self::SEND_PATH, array(
            'to'      => (string) $phoneNumber,
            'message' => (string) $smsText,
        ));

        $status = $answer['status'];
        $body   = $answer['body'];

        if ($status >= 200 && $status < 300 && is_array($body) && !empty($body['success'])) {
            return;
        }

        if ($status === 401) {
            throw new APIException(Piwik::translate('SMSTunnelProvider_ErrorBadKey'));
        }

        if ($status === 403 && is_array($body) && ($body['code'] ?? '') === 'PERMISSION_REQUIRED') {
            throw new APIException(Piwik::translate('SMSTunnelProvider_ErrorKeyCannotSend'));
        }

        $reason = self::reasonFrom($body);
        if ($status >= 400 && $status < 500 && $reason !== '') {
            throw new APIException(Piwik::translate('SMSTunnelProvider_ErrorRefused', array($reason)));
        }

        throw new APIException(Piwik::translate('SMSTunnelProvider_ErrorUnexpected', array((string) $status)));
    }

    /**
     * SMSTunnel has no credits: the phone's own SIM sends the texts. Shows what the plan still
     * allows today when the key may read it, else a fixed sentence. Throws only for a refused key,
     * which is what the Mobile Messaging settings page reports as a wrong configuration.
     */
    public function getCreditLeft($credentials)
    {
        try {
            $answer = $this->request($credentials, 'GET', self::USAGE_PATH);
        } catch (APIException $e) {
            return Piwik::translate('SMSTunnelProvider_NoCredits');
        }

        if ($answer['status'] === 401) {
            throw new APIException(Piwik::translate('SMSTunnelProvider_ErrorBadKey'));
        }

        $left = $answer['body']['data']['remaining']['smsClean'] ?? null;
        if ($answer['status'] !== 200 || (!is_int($left) && $left !== 'unlimited')) {
            return Piwik::translate('SMSTunnelProvider_NoCredits');
        }

        if ($left === 'unlimited') {
            $left = Piwik::translate('SMSTunnelProvider_Unlimited');
        }

        return Piwik::translate('SMSTunnelProvider_LeftToday', array((string) $left));
    }

    /**
     * The address of the API. Always https://smstunnel.io, unless config/config.ini.php names another
     * one, which the plugin's tests do to reach a local stand-in:
     *
     *   [SMSTunnelProvider]
     *   api_base_url = "http://127.0.0.1:8080"
     */
    public static function getApiBaseUrl()
    {
        $section = Config::getInstance()->SMSTunnelProvider;
        $url     = is_array($section) ? trim((string) ($section['api_base_url'] ?? '')) : '';

        if ($url === '' || !preg_match('#^https?://[^\s/?\#]+(/[^\s?\#]*)?$#i', $url)) {
            return self::DEFAULT_API_BASE_URL;
        }

        return rtrim($url, '/');
    }

    /**
     * One request, never repeated.
     *
     * @return array{status: int, body: mixed} body is the decoded JSON, or null when it is not JSON
     * @throws APIException when there is no key, or no answer
     */
    private function request($credentials, $httpMethod, $path, $json = null)
    {
        $apiKey = is_array($credentials) ? trim((string) ($credentials['apiKey'] ?? '')) : '';

        // A key is letters, digits, "_" and "-"; nothing else may reach a request header.
        if ($apiKey === '' || !preg_match('/^[A-Za-z0-9_\-.]{8,200}$/', $apiKey)) {
            throw new APIException(Piwik::translate(
                $apiKey === '' ? 'SMSTunnelProvider_ErrorNoKey' : 'SMSTunnelProvider_ErrorBadKey'
            ));
        }

        $headers = array('X-API-Key: ' . $apiKey, 'Accept: application/json');
        if ($json !== null) {
            $headers[] = 'Content-Type: application/json';
        }

        try {
            $result = Http::sendHttpRequestBy(
                Http::getTransportMethod(),
                self::getApiBaseUrl() . $path,
                self::SOCKET_TIMEOUT,
                $userAgent = null,
                $destinationPath = null,
                $file = null,
                $followDepth = 0,
                $acceptLanguage = false,
                $acceptInvalidSslCertificate = false,
                $byteRange = false,
                $getExtendedInfo = true,
                $httpMethod,
                $httpUserName = null,
                $httpPassword = null,
                $json === null ? null : json_encode($json, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
                $headers
            );
        } catch (Exception $e) {
            throw new APIException(Piwik::translate('SMSTunnelProvider_ErrorNoAnswer', array($e->getMessage())));
        }

        $status = is_array($result) ? (int) ($result['status'] ?? 0) : 0;
        $data   = is_array($result) ? ($result['data'] ?? null) : null;

        return array(
            'status' => $status,
            'body'   => is_string($data) ? @json_decode($data, true) : null,
        );
    }

    /**
     * The API's own words for an error: "message" is a sentence, or a list of them.
     */
    private static function reasonFrom($body)
    {
        $message = is_array($body) ? ($body['message'] ?? '') : '';
        if (is_array($message)) {
            $message = implode('; ', array_filter($message, 'is_string'));
        }
        if (!is_string($message)) {
            return '';
        }

        return mb_substr(trim(strip_tags($message)), 0, 300);
    }
}
