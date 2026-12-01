# Add to LEF CRM from LinkedIn

After the capture form is deployed on crm.lef.tec.br, set this up once on your iPhone in Apple Shortcuts.

1. Tap **+** to create a shortcut. Name it **Add to LEF CRM**.
2. In the shortcut’s **Details**, enable **Show in Share Sheet**. Set the accepted input types to **URLs** and **Text**.
3. Add **Get URLs from Input** and use **Shortcut Input** as its input.
4. Add **Get Item from List** and choose **First Item** from the URLs.
5. Add **URL Encode** and encode the item from the previous step.
6. Add **Text**. Type `https://crm.lef.tec.br/#capture?url=` and immediately after the equals sign insert the **URL Encoded Text** variable from step 5.
7. Add **Open URLs** using the **Text** result. Save the shortcut.

In LinkedIn, open a person’s profile and tap **More → Share via… → Add to LEF CRM**. Sign in if prompted. A single matching CRM profile opens directly. For a new contact, LEF automatically searches Lusha with the shared LinkedIn URL, saves the matched name and opens the contact. If the key is missing, the search finds no match, or a request fails, LEF opens the manual form. Configure your Lusha API key in the web CRM first. Search may use a credit. **Save without lookup** saves the displayed name, initially the LinkedIn username. To add an email or phone later, use **Lusha** on the saved contact.

On Android, or when the shared link is a shortened redirect, copy the full LinkedIn profile URL containing `/in/`. Open **Persons → Add LinkedIn profile** in the web CRM, paste the link and tap **Continue**.
