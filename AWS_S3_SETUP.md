# 🚀 AWS S3 Public Bucket Setup Guide

Follow these steps to create an S3 bucket that allows your server to **upload** files and allows anyone with the URL to **view** (read) them.

---

### Phase 1: Create the Bucket
1.  Log in to the [AWS S3 Console](https://s3.console.aws.amazon.com/).
2.  Click **Create bucket**.
3.  **Bucket name**: Enter your bucket name (e.g., `bridgepay-live` or `bridgepay-test`).
4.  **AWS Region**: Select the region closest to you (e.g., `us-east-1`).

---

### Phase 2: Object Ownership & Public Access
1.  **Object Ownership**: Select **ACLs enabled**.
    *   Choose **Bucket owner preferred**. (This allows our server to set files as 'public-read').
2.  **Block Public Access settings for this bucket**:
    *   **UNCHECK** the box that says "Block all public access".
    *   A warning will appear; check the box that says *"I acknowledge that the current settings might result in this bucket and the objects within it becoming public."*

---

### Phase 3: Bucket Policy (The "Read" Permission)
Once the bucket is created:
1.  Click on your bucket name.
2.  Go to the **Permissions** tab.
3.  Scroll down to **Bucket policy** and click **Edit**.
4.  Paste the following JSON (replace `YOUR-BUCKET-NAME` with your actual bucket name):

```json
{
    "Version": "2012-10-17",
    "Statement": [
        {
            "Sid": "PublicReadGetObject",
            "Effect": "Allow",
            "Principal": "*",
            "Action": "s3:GetObject",
            "Resource": "arn:aws:s3:::YOUR-BUCKET-NAME/*"
        }
    ]
}
```
5.  Click **Save changes**.

---

### Phase 4: CORS Configuration (For Frontend/Web)
To ensure your mobile/web app can display these images without errors:
1.  In the same **Permissions** tab, scroll to the bottom to **Cross-origin resource sharing (CORS)**.
2.  Click **Edit** and paste this:

```json
[
    {
        "AllowedHeaders": ["*"],
        "AllowedMethods": ["GET", "HEAD"],
        "AllowedOrigins": ["*"],
        "ExposeHeaders": []
    }
]
```
3.  Click **Save changes**.

---

### Phase 5: Re-enable ACLs in Code
Now that you have enabled ACLs on the AWS Console, we can re-enable the `public-read` setting in our code to ensure every file uploaded is explicitly marked as public.

I will update your `storage.service.ts` to include `ACL: 'public-read'` again once you've done these steps.

---

### ✅ Summary of what this does:
*   **Permissions**: Allows your IAM User (via Access Key) to Write/Delete.
*   **Bucket Policy**: Allows the whole world to Read (View) via the URL.
*   **CORS**: Allows browsers to load the images without "Blocked by CORS" errors.
