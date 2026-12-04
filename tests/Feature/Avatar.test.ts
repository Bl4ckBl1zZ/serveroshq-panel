/** tests/Feature/AvatarTest.php. */
import { expect, test } from 'vitest';
import { UserFactory } from '@tests/factories';
import { actingAs, route, Storage, UploadedFile } from '@tests/harness';

test('users can upload a profile picture', async () => {
    Storage.fake('public');
    const user = await UserFactory.new().create();

    (await actingAs(user).call('POST', route('profile.avatar.update'), {}, {}, { avatar: UploadedFile.fake().image('me.jpg', 400, 400) })).assertSessionHasNoErrors();

    await user.refresh();
    Storage.disk('public').assertExists(user.avatar_path!);
    expect(user.avatar).toMatch(new RegExp(`${user.avatar_path!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
    const array = user.toArray();
    expect(array).toHaveProperty('avatar');
    expect(array).not.toHaveProperty('avatar_path');
});

test('uploading again replaces the old picture', async () => {
    Storage.fake('public');
    const user = await UserFactory.new().create();

    await actingAs(user).call('POST', route('profile.avatar.update'), {}, {}, { avatar: UploadedFile.fake().image('one.jpg') });
    const first = (await user.refresh()).avatar_path!;

    await actingAs(user).call('POST', route('profile.avatar.update'), {}, {}, { avatar: UploadedFile.fake().image('two.jpg') });

    Storage.disk('public').assertMissing(first);
    Storage.disk('public').assertExists((await user.refresh()).avatar_path!);
});

test('users can remove their profile picture', async () => {
    Storage.fake('public');
    const user = await UserFactory.new().create();
    await actingAs(user).call('POST', route('profile.avatar.update'), {}, {}, { avatar: UploadedFile.fake().image('me.jpg') });
    const path = (await user.refresh()).avatar_path!;

    await actingAs(user).delete(route('profile.avatar.destroy'));

    Storage.disk('public').assertMissing(path);
    expect((await user.refresh()).avatar).toBeNull();
});

test('profile pictures must be small images', async () => {
    Storage.fake('public');

    (await actingAs(await UserFactory.new().create()).call('POST', route('profile.avatar.update'), {}, {}, { avatar: UploadedFile.fake().image('huge.jpg').reportingSize(6000) })).assertSessionHasErrors('avatar');
});
