import { Alert, Platform } from 'react-native';

export function notify(title: string, message: string) {
  if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.alert === 'function') {
    window.alert(title ? `${title}\n\n${message}` : message);
    return;
  }
  Alert.alert(title, message, [{ text: 'OK' }]);
}

export function confirmAction(title: string, message: string, destructive = true): Promise<boolean> {
  if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.confirm === 'function') {
    return Promise.resolve(window.confirm(title ? `${title}\n\n${message}` : message));
  }
  return new Promise(resolve => {
    Alert.alert(
      title,
      message,
      [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        {
          text: 'Confirm',
          style: destructive ? 'destructive' : 'default',
          onPress: () => resolve(true),
        },
      ]
    );
  });
}

