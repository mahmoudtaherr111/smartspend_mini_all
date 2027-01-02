import 'package:flutter_test/flutter_test.dart';
import 'package:smartspend_app/src/config/app_config.dart';

void main() {
  test('a debug build reaches the development server from the emulator', () {
    final android = AppConfig.resolve(
      environment: 'development',
      apiUrl: '',
      isReleaseBuild: false,
      platform: 'android',
    );
    final ios = AppConfig.resolve(
      environment: 'development',
      apiUrl: '',
      isReleaseBuild: false,
      platform: 'ios',
    );

    expect(android.apiBaseUri, Uri.parse('http://10.0.2.2:3000'));
    expect(ios.apiBaseUri, Uri.parse('http://localhost:3000'));
    expect(android.userAgent, 'SmartSpend-Mobile (android; development)');
  });

  test('the user agent carries the version, so the server can count versions in use', () {
    final config = AppConfig.resolve(
      environment: 'production',
      apiUrl: 'https://api.example.test',
      isReleaseBuild: true,
      platform: 'ios',
      appVersion: '1.4.0',
    );
    expect(config.userAgent, 'SmartSpend-Mobile (ios; production; 1.4.0)');
  });

  test(
    'the user agent appends a sanitized hardware model after the version block',
    () {
      final config = AppConfig.resolve(
        environment: 'production',
        apiUrl: 'https://api.example.test',
        isReleaseBuild: true,
        platform: 'android',
        appVersion: '1.4.0',
        deviceModel: 'Google Pixel 8\n(Pro)',
      );
      expect(
        config.userAgent,
        'SmartSpend-Mobile (android; production; 1.4.0) Google Pixel 8 Pro',
      );

      final iosConfig = AppConfig.resolve(
        environment: 'production',
        apiUrl: 'https://api.example.test',
        isReleaseBuild: true,
        platform: 'ios',
        appVersion: '1.4.0',
        deviceModel: 'iPhone16,1',
      );
      expect(
        iosConfig.userAgent,
        'SmartSpend-Mobile (ios; production; 1.4.0) iPhone16,1',
      );
    },
  );

  test('a release build without an API address refuses to start', () {
    expect(
      () => AppConfig.resolve(
        environment: 'production',
        apiUrl: '',
        isReleaseBuild: true,
        platform: 'android',
      ),
      throwsStateError,
    );
  });

  test('a release build refuses plain HTTP', () {
    expect(
      () => AppConfig.resolve(
        environment: 'production',
        apiUrl: 'http://api.example.test',
        isReleaseBuild: true,
        platform: 'ios',
      ),
      throwsStateError,
    );
  });

  test('a release build takes the address it was given', () {
    final config = AppConfig.resolve(
      environment: 'production',
      apiUrl: 'https://api.example.test',
      isReleaseBuild: true,
      platform: 'ios',
    );

    expect(config.apiBaseUri.host, 'api.example.test');
    expect(config.isProduction, isTrue);
  });
}
