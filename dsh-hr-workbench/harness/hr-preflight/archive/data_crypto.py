"""Authenticated field encryption with a separately provisioned key file."""
from hashlib import sha256
import os
from pathlib import Path

from cryptography.fernet import Fernet, InvalidToken
from storage import StorageError

PREFIX = b'HRCRYPT1:'


class DataCipher:
    """Keep text and binary SQL values encrypted with authenticated type tags."""

    def __init__(self, database: Path):
        configured = os.environ.get('HR_WORKBENCH_KEY_FILE')
        if not configured and os.environ.get('HR_WORKBENCH_AUTH') == 'feishu':
            raise StorageError('请配置 HR_WORKBENCH_KEY_FILE，指向独立保存的加密密钥文件')
        key_path = Path(configured) if configured else Path(__file__).resolve().parents[2] / '.cache' / 'hr-keys' / (
            sha256(str(database.resolve()).encode()).hexdigest() + '.key')
        if not configured and not key_path.exists():
            key_path.parent.mkdir(parents=True, exist_ok=True)
            try:
                with key_path.open('xb') as output:
                    output.write(Fernet.generate_key())
                key_path.chmod(0o600)
            except FileExistsError:
                pass  # Another local instance has provisioned this same mock database key.
        try:
            self.fernet = Fernet(key_path.read_bytes().strip())
        except (OSError, ValueError) as error:
            raise StorageError('无法读取有效加密密钥；请恢复原密钥，不要覆盖已有数据库') from error

    def encrypt(self, value: str | bytes) -> bytes:
        payload = b'T' + value.encode('utf-8') if isinstance(value, str) else b'B' + value
        return PREFIX + self.fernet.encrypt(payload)

    def decrypt(self, value: bytes) -> str | bytes:
        if not isinstance(value, bytes) or not value.startswith(PREFIX):
            raise StorageError('数据库包含未加密内容，请停止服务并检查迁移结果')
        try:
            payload = self.fernet.decrypt(value[len(PREFIX):])
        except InvalidToken as error:
            raise StorageError('数据库解密失败，请核对原密钥或恢复完整备份') from error
        return payload[1:].decode('utf-8') if payload[:1] == b'T' else payload[1:]

    def install(self, db):
        """Register connection-local SQL functions required by encrypted columns."""
        db.create_function('hr_encrypt', 1, self.encrypt)
        db.create_function('hr_decrypt', 1, self.decrypt)


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description='Create a separate workbench encryption key without overwriting files.')
    parser.add_argument('path', type=Path)
    target = parser.parse_args().path
    target.parent.mkdir(parents=True, exist_ok=True)
    with target.open('xb') as output:
        output.write(Fernet.generate_key())
    target.chmod(0o600)
    print('密钥已创建；请限制目录权限，并单独保存备份')
