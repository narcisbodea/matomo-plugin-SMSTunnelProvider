<?php

/**
 * Test helper: sets up a fresh Matomo the way its web installer does (tables, a super user, one
 * site), with Matomo's own classes, and prints a token for the HTTP API. Runs inside the test
 * container only, as www-data: php /e2e/install.php
 *
 * @author NARBOWEB SRL <support@smstunnel.io>
 */

define('PIWIK_DOCUMENT_ROOT', '/var/www/html');
define('PIWIK_INCLUDE_PATH', PIWIK_DOCUMENT_ROOT);
define('PIWIK_USER_PATH', PIWIK_DOCUMENT_ROOT);
define('PIWIK_ENABLE_DISPATCH', false);

require_once PIWIK_INCLUDE_PATH . '/core/bootstrap.php';

use Piwik\Access;
use Piwik\Application\Environment;
use Piwik\DbHelper;
use Piwik\Plugin\Manager;
use Piwik\Plugins\SitesManager\API as SitesApi;
use Piwik\Plugins\UsersManager\API as UsersApi;
use Piwik\Plugins\UsersManager\Model as UsersModel;
use Piwik\Updater;
use Piwik\Version;

$environment = new Environment('cli');
$environment->init();

if (!DbHelper::getTablesInstalled()) {
    DbHelper::createTables();
    DbHelper::createAnonymousUser();
    DbHelper::recordInstallVersion();
    $updater = new Updater();
    $updater->recordComponentSuccessfullyUpdated('core', Version::VERSION);
}

$plugins = Manager::getInstance();
$plugins->loadActivatedPlugins();
$plugins->installLoadedPlugins();

$login    = 'admin';
$password = 'local-test-only-' . bin2hex(random_bytes(4));

$token = Access::doAsSuperUser(function () use ($login, $password) {
    $users = UsersApi::getInstance();
    if (!$users->userExists($login)) {
        $users->addUser($login, $password, 'admin@example.test');
        $users->setSuperUserAccess($login, true);
    }
    if (!SitesApi::getInstance()->getAllSitesId()) {
        SitesApi::getInstance()->addSite('Example', array('https://example.test'));
    }
    $model = new UsersModel();
    $token = $model->generateRandomTokenAuth();
    $model->addTokenAuth($login, $token, 'plugin end-to-end test', date('Y-m-d H:i:s'));

    return $token;
});

echo json_encode(array('version' => Version::VERSION, 'php' => PHP_VERSION, 'login' => $login, 'password' => $password, 'token' => $token)), "\n";
